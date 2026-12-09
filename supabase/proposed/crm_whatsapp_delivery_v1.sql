-- PROPOSED ONLY. Requires CRM foundation, crm_private, can_manage_commercial,
-- can_manage_operations, crm_normalize_client_phone (quick-service migration).
-- No credentials, provider activation or contact side effects.
begin;
create table crm_private.whatsapp_bindings (
 actor_id uuid references auth.users(id), alias text not null check(alias ~ '^[a-z0-9_-]{1,64}$'),
 scope text not null check(scope in ('individual','institutional')),
 phone_id text not null check(phone_id ~ '^[0-9]{1,30}$'),
 approved boolean not null default false,
 institutional_role boolean not null default false,
 templates jsonb not null check(jsonb_typeof(templates)='object'),
 primary key(actor_id,alias), check(scope<>'institutional' or institutional_role)
);
create table crm_private.whatsapp_consents (
 actor_id uuid references auth.users(id), client_id bigint references public.clients(id),
 alias text not null, sender_phone_id text not null, phone text not null, evidence text not null check(length(trim(evidence)) between 3 and 300),
 granted boolean not null, recorded_at timestamptz not null default now(),
 primary key(actor_id,client_id,alias), foreign key(actor_id,alias) references crm_private.whatsapp_bindings
);
create table public.crm_whatsapp_outbox (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null references auth.users(id),
 client_id bigint not null references public.clients(id), alias text not null, sender_phone_id text not null,
 template text not null, language text not null, params jsonb not null,
 state text not null default 'pending' check(state in ('pending','processing','sent','failed','unknown')),
 lease uuid, lease_until timestamptz, provider_id text unique,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 foreign key(owner_id,alias) references crm_private.whatsapp_bindings
);
create index on public.crm_whatsapp_outbox(owner_id,created_at);
create table crm_private.whatsapp_requests (
 actor_id uuid references auth.users(id), request_id uuid, payload jsonb not null,
 result jsonb not null, primary key(actor_id,request_id)
);
create table public.crm_whatsapp_events (
 id bigint generated always as identity primary key,
 outbox_id uuid not null references public.crm_whatsapp_outbox(id),
 owner_id uuid not null references auth.users(id), state text not null,
 created_at timestamptz not null default now()
);
alter table crm_private.whatsapp_bindings enable row level security;
alter table crm_private.whatsapp_consents enable row level security;
alter table crm_private.whatsapp_requests enable row level security;
alter table public.crm_whatsapp_outbox enable row level security;
alter table public.crm_whatsapp_events enable row level security;
revoke all on crm_private.whatsapp_bindings,crm_private.whatsapp_consents,crm_private.whatsapp_requests,
 public.crm_whatsapp_outbox,public.crm_whatsapp_events from public,anon,authenticated,service_role;
grant select on public.crm_whatsapp_outbox,public.crm_whatsapp_events to authenticated;
create policy whatsapp_owner on public.crm_whatsapp_outbox for select to authenticated using(owner_id=(select auth.uid()) and public.can_manage_commercial());
create policy whatsapp_event_owner on public.crm_whatsapp_events for select to authenticated using(owner_id=(select auth.uid()) and public.can_manage_commercial());
-- Binding provisioning is deliberately DBA-only, not a user-callable self-declaration RPC.

create function public.crm_whatsapp_read() returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.can_manage_commercial() then raise exception using errcode='42501',message='Unauthorized'; end if;
 return jsonb_build_object(
 'items',coalesce((select jsonb_agg(to_jsonb(q) order by q.created_at desc) from (select id,client_id,alias,template,language,state,created_at from public.crm_whatsapp_outbox where owner_id=auth.uid() order by created_at desc limit 100) q),'[]'::jsonb),
 'pending_count',(select count(*) from public.crm_whatsapp_outbox where owner_id=auth.uid() and state='pending'),
 'clients',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name)) from public.clients where broker_id=auth.uid() and deleted_at is null),'[]'::jsonb),
 'senders',coalesce((select jsonb_agg(jsonb_build_object('alias',alias,'scope',scope,'phone_id',phone_id,'templates',templates)) from crm_private.whatsapp_bindings where actor_id=auth.uid() and approved and (scope='individual' or (institutional_role and public.can_manage_operations()))),'[]'::jsonb));
end $$;

create function public.crm_whatsapp_command(p_request uuid,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); c public.clients; b crm_private.whatsapp_bindings;
 r crm_private.whatsapp_requests; consent crm_private.whatsapp_consents; result jsonb; oid uuid; spec jsonb; phone text;
begin
 if u is null or not public.can_manage_commercial() then raise exception using errcode='42501',message='Unauthorized'; end if;
 if p_request is null or p_payload is null or jsonb_typeof(p_payload)<>'object' or p_payload->>'client_id' is null then raise exception using errcode='22023',message='Invalid command'; end if;
 select * into c from public.clients where id=(p_payload->>'client_id')::bigint for share;
 if not found or c.broker_id is distinct from u or c.deleted_at is not null then raise exception using errcode='42501',message='Client unavailable'; end if;
 select * into b from crm_private.whatsapp_bindings where actor_id=u and alias=p_payload->>'alias' for share;
 if not found or not b.approved or (b.scope='institutional' and (not b.institutional_role or not public.can_manage_operations())) then raise exception using errcode='42501',message='Sender unavailable'; end if;
 perform pg_advisory_xact_lock(hashtextextended(u::text||p_request::text,0));
 select * into r from crm_private.whatsapp_requests where actor_id=u and request_id=p_request;
 if found then
  if r.payload<>p_payload then raise exception using errcode='PT409',message='Request conflict'; end if;
  return r.result;
 end if;
 phone:=public.crm_normalize_client_phone(c.phone);
 if phone is null then raise exception using errcode='22023',message='Client requires approved international phone'; end if;
 if p_payload->>'action'='consent' then
  if p_payload-array['action','client_id','alias','granted','evidence']<>'{}'::jsonb or jsonb_typeof(p_payload->'granted') is distinct from 'boolean' or jsonb_typeof(p_payload->'evidence') is distinct from 'string' then raise exception using errcode='22023',message='Invalid consent'; end if;
  insert into crm_private.whatsapp_consents(actor_id,client_id,alias,sender_phone_id,phone,evidence,granted)
   values(u,c.id,b.alias,b.phone_id,phone,p_payload->>'evidence',(p_payload->>'granted')::boolean)
   on conflict(actor_id,client_id,alias) do update set sender_phone_id=excluded.sender_phone_id,phone=excluded.phone,evidence=excluded.evidence,granted=excluded.granted,recorded_at=now();
  result:=jsonb_build_object('consent_saved',true);
 elsif p_payload->>'action'='enqueue' then
  if p_payload-array['action','client_id','alias','template','language','params']<>'{}'::jsonb then raise exception using errcode='22023',message='Invalid fields'; end if;
  select * into consent from crm_private.whatsapp_consents where actor_id=u and client_id=c.id and alias=b.alias for share;
  if not found or not consent.granted or consent.phone<>phone or consent.sender_phone_id<>b.phone_id then raise exception using errcode='42501',message='Explicit saved consent required'; end if;
  spec:=b.templates->(p_payload->>'template')->(p_payload->>'language');
  if spec is null or jsonb_typeof(spec)<>'number' or jsonb_typeof(p_payload->'params') is distinct from 'array' then raise exception using errcode='22023',message='Template not approved'; end if;
  if spec::text !~ '^[0-9]{1,2}$' or (spec::text)::integer>20 or jsonb_array_length(p_payload->'params')<>(spec::text)::integer or exists(select 1 from jsonb_array_elements(p_payload->'params') v where jsonb_typeof(v)<>'string' or length(v#>>'{}')>500 or (v#>>'{}') ~ '[[:cntrl:]]') then raise exception using errcode='22023',message='Invalid parameters'; end if;
  if jsonb_typeof(p_payload->'template') is distinct from 'string' or jsonb_typeof(p_payload->'language') is distinct from 'string' or p_payload->>'template' !~ '^[a-z0-9_]{1,128}$' or p_payload->>'language' !~ '^[a-z]{2,3}(_[A-Z]{2})?$' then raise exception using errcode='22023',message='Invalid template'; end if;
  insert into public.crm_whatsapp_outbox(owner_id,client_id,alias,sender_phone_id,template,language,params) values(u,c.id,b.alias,b.phone_id,p_payload->>'template',p_payload->>'language',p_payload->'params') returning id into oid;
  insert into public.crm_whatsapp_events(outbox_id,owner_id,state) values(oid,u,'pending');
  result:=jsonb_build_object('id',oid,'state','pending');
 else raise exception using errcode='22023',message='Explicit command required'; end if;
 insert into crm_private.whatsapp_requests values(u,p_request,p_payload,result);
 return result;
end $$;

-- Explicit actor lookup: service workers must not impersonate an auth session.
create function crm_private.whatsapp_actor_allowed(actor uuid, institutional boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.user_roles r join auth.users u on u.id=r.id
 -- Older Auth schemas delete users physically and do not expose deleted_at.
 where r.id=actor and r.disabled_at is null and (to_jsonb(u)->>'deleted_at') is null
 and (u.banned_until is null or u.banned_until<=now())
 and r.role::text in ('admin','manager','broker','corretor')
 and (not institutional or r.role::text in ('admin','manager'))
 and (r.role::text in ('admin','manager') or exists(select 1 from public.brokers b where b.id=r.id and b.active)))
$$;
revoke all on function crm_private.whatsapp_actor_allowed(uuid,boolean) from public,anon,authenticated,service_role;

-- Service-only. Expired leases are never reclaimed: the remote send might have happened.
create function public.crm_whatsapp_claim() returns jsonb
language plpgsql security definer set search_path='' as $$
declare q public.crm_whatsapp_outbox; b crm_private.whatsapp_bindings; c public.clients; v_phone text; l uuid:=gen_random_uuid();
begin
 with expired as (update public.crm_whatsapp_outbox set state='unknown',updated_at=now() where state='processing' and lease_until<now() returning *)
 insert into public.crm_whatsapp_events(outbox_id,owner_id,state) select id,owner_id,'unknown' from expired;
 select * into q from public.crm_whatsapp_outbox where state='pending' order by created_at,id for update skip locked limit 1;
 if not found then return null; end if;
 select * into b from crm_private.whatsapp_bindings where actor_id=q.owner_id and alias=q.alias for share;
 select * into c from public.clients where id=q.client_id for share;
 v_phone:=public.crm_normalize_client_phone(c.phone);
 if not b.approved or b.phone_id<>q.sender_phone_id or c.broker_id is distinct from q.owner_id or c.deleted_at is not null or v_phone is null
 or not crm_private.whatsapp_actor_allowed(q.owner_id,b.scope='institutional') or (b.scope='institutional' and not b.institutional_role)
 or not exists(select 1 from crm_private.whatsapp_consents s where s.actor_id=q.owner_id and s.client_id=q.client_id and s.alias=q.alias and s.granted and s.phone=v_phone and s.sender_phone_id=b.phone_id)
 or b.templates->q.template->q.language is distinct from to_jsonb(jsonb_array_length(q.params)) then
  update public.crm_whatsapp_outbox set state='failed',updated_at=now() where id=q.id;
  insert into public.crm_whatsapp_events(outbox_id,owner_id,state) values(q.id,q.owner_id,'failed'); return null;
 end if;
 update public.crm_whatsapp_outbox set state='processing',lease=l,lease_until=now()+interval '2 minutes',updated_at=now() where id=q.id;
 insert into public.crm_whatsapp_events(outbox_id,owner_id,state) values(q.id,q.owner_id,'processing');
 return jsonb_build_object('id',q.id,'lease',l,'owner_id',q.owner_id,'alias',q.alias,'phone_id',b.phone_id,'to',v_phone,'template',q.template,'language',q.language,'params',q.params);
end $$;

-- A second, fail-closed check immediately before the worker's provider call.
create function public.crm_whatsapp_dispatch_allowed(p_id uuid,p_lease uuid) returns boolean
language sql security definer set search_path='' as $$
 select exists(select 1 from public.crm_whatsapp_outbox q
 join crm_private.whatsapp_bindings b on b.actor_id=q.owner_id and b.alias=q.alias
 join public.clients c on c.id=q.client_id
 join crm_private.whatsapp_consents s on s.actor_id=q.owner_id and s.client_id=q.client_id and s.alias=q.alias
 where q.id=p_id and q.lease=p_lease and q.state='processing' and q.lease_until>now()
 and crm_private.whatsapp_actor_allowed(q.owner_id,b.scope='institutional')
 and b.approved and b.phone_id=q.sender_phone_id and (b.scope='individual' or b.institutional_role)
 and c.broker_id=q.owner_id and c.deleted_at is null
 and s.granted and s.phone=public.crm_normalize_client_phone(c.phone) and s.sender_phone_id=b.phone_id
 and b.templates->q.template->q.language=to_jsonb(jsonb_array_length(q.params)))
$$;
revoke all on function public.crm_whatsapp_dispatch_allowed(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.crm_whatsapp_dispatch_allowed(uuid,uuid) to service_role;

create function public.crm_whatsapp_result(p_id uuid,p_lease uuid,p_state text,p_provider_id text default null) returns void
language plpgsql security definer set search_path='' as $$
declare q public.crm_whatsapp_outbox;
begin
 select * into q from public.crm_whatsapp_outbox where id=p_id for update;
 if not found or q.lease is distinct from p_lease or p_lease is null then raise exception using errcode='42501',message='Invalid lease'; end if;
 if p_state is null or p_state not in ('sent','failed','unknown') or (p_state='sent' and (coalesce(p_provider_id,'') !~ '^wamid\.[A-Za-z0-9=+/_-]+$' or length(p_provider_id)>506)) or (p_state<>'sent' and p_provider_id is not null) then raise exception using errcode='22023',message='Invalid result'; end if;
 if q.state=p_state and q.provider_id is not distinct from p_provider_id then return; end if;
 if q.state<>'processing' then raise exception using errcode='PT409',message='Terminal state'; end if;
 if q.lease_until<now() then p_state:='unknown'; p_provider_id:=null; end if;
 update public.crm_whatsapp_outbox set state=p_state,provider_id=p_provider_id,updated_at=now() where id=q.id;
 insert into public.crm_whatsapp_events(outbox_id,owner_id,state) values(q.id,q.owner_id,p_state);
end $$;
revoke all on function public.crm_whatsapp_read(),public.crm_whatsapp_command(uuid,jsonb),public.crm_whatsapp_claim(),public.crm_whatsapp_result(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.crm_whatsapp_read(),public.crm_whatsapp_command(uuid,jsonb) to authenticated;
grant execute on function public.crm_whatsapp_claim(),public.crm_whatsapp_result(uuid,uuid,text,text) to service_role;
commit;
