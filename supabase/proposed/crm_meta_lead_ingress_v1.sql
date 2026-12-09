-- PROPOSED ONLY. No remote application authorized.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
-- Commercial intake is work to do, not an exclusive appointment. Legacy tasks
-- retain their existing reservation semantics.
alter table public.tasks add column reserves_schedule boolean not null default true;
create or replace function crm_private.visit_outcome_schedule_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare instant timestamptz; previous timestamptz; active boolean; was_active boolean;
begin
 if tg_table_name='visits' then
  instant:=new.scheduled_at; active:=new.status not in ('realizada','cancelada');
  if tg_op='UPDATE' then previous:=old.scheduled_at; was_active:=old.status not in ('realizada','cancelada'); end if;
 else
  instant:=new.due_at; active:=new.reserves_schedule and new.status<>'concluida' and new.deleted_at is null;
  if tg_op='UPDATE' then previous:=old.due_at; was_active:=old.reserves_schedule and old.status<>'concluida' and old.deleted_at is null; end if;
 end if;
 if not active or (tg_op='UPDATE' and was_active and instant=previous and new.broker_id is not distinct from old.broker_id) then return new; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('visit-outcome-schedule:'||new.broker_id::text,0));
 if exists(select 1 from public.visits v where v.broker_id=new.broker_id and v.status not in ('realizada','cancelada')
  and not(tg_table_name='visits' and v.id=new.id) and date_trunc('minute',v.scheduled_at)=date_trunc('minute',instant))
 or exists(select 1 from public.tasks t where t.broker_id=new.broker_id and t.reserves_schedule and t.status<>'concluida' and t.deleted_at is null
  and not(tg_table_name='tasks' and t.id=new.id) and date_trunc('minute',t.due_at)=date_trunc('minute',instant)) then
  raise exception 'Schedule conflict' using errcode='PT409'; end if;
 return new;
end $$;
revoke all on function crm_private.visit_outcome_schedule_guard() from public,anon,authenticated,service_role;

-- Preserve the unit-9 transaction, adding reservation-aware task prechecks.
create or replace function public.crm_visit_outcome_record(p_id bigint,p_expected_revision bigint,p_request_id uuid,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='10s' as $$
declare v public.visits; r public.crm_visit_outcome_requests; target_status public.visit_status;
 event_id bigint; task_id bigint; due timestamptz; scheduled timestamptz; occurred timestamptz;
 outcome text; answer jsonb; request jsonb;
begin
 if not crm_private.visit_outcome_owned(p_id) then raise exception 'Not authorized' using errcode='42501'; end if;
 if p_request_id is null or p_expected_revision is null or p_expected_revision<0 then raise exception 'Invalid request' using errcode='22023'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(auth.uid()::text||p_request_id::text,0));
 select * into v from public.visits where id=p_id for update;
 if not crm_private.visit_outcome_owned(p_id) then raise exception 'Not authorized' using errcode='42501'; end if;
 -- Hold related records against deletion/ownership changes until commit.
 perform 1 from public.clients where id=v.client_id for share;
 perform 1 from public.properties where id=v.property_id for share;
 if not crm_private.visit_outcome_owned(p_id) then raise exception 'Not authorized' using errcode='42501'; end if;
 request:=jsonb_build_object('id',p_id,'revision',p_expected_revision,'payload',p_payload);
 select * into r from public.crm_visit_outcome_requests where actor_id=auth.uid() and request_id=p_request_id;
 if found then
  if r.payload is distinct from request then raise exception 'Request reused with different payload' using errcode='PT409'; end if;
  return r.result;
 end if;
 if v.outcome_revision<>p_expected_revision then raise exception 'Visit changed; reload' using errcode='PT409'; end if;
 if p_payload is null or jsonb_typeof(p_payload)<>'object' or
 (select array_agg(k order by k) from jsonb_object_keys(p_payload) k) is distinct from
 array['client_id','followup_due_at','followup_title','occurred_at','outcome','property_id','reason','result','scheduled_at']::text[] then
  raise exception 'Full payload required' using errcode='22023'; end if;
 if (p_payload->>'client_id')::bigint is distinct from v.client_id or (p_payload->>'property_id')::bigint is distinct from v.property_id then
  raise exception 'Related records not authorized' using errcode='42501'; end if;
 outcome:=p_payload->>'outcome';
 if outcome is null or outcome not in ('confirmed','completed','cancelled','absent','rescheduled')
 or jsonb_typeof(p_payload->'result')<>'string' or length(trim(p_payload->>'result')) not between 1 and 2000
 or jsonb_typeof(p_payload->'reason')<>'string' or length(trim(p_payload->>'reason')) not between 1 and 500 then
 raise exception 'Outcome, result and reason required' using errcode='22023'; end if;
 if jsonb_typeof(p_payload->'client_id')<>'number' or jsonb_typeof(p_payload->'property_id')<>'number'
 or jsonb_typeof(p_payload->'outcome')<>'string' or jsonb_typeof(p_payload->'scheduled_at')<>'string'
 or jsonb_typeof(p_payload->'occurred_at') not in ('string','null')
 or jsonb_typeof(p_payload->'followup_due_at') not in ('string','null')
 or jsonb_typeof(p_payload->'followup_title') not in ('string','null') then
 raise exception 'Invalid payload types' using errcode='22023'; end if;
 target_status:=case outcome when 'confirmed' then 'confirmada' when 'completed' then 'realizada'
 when 'rescheduled' then 'remarcada' else 'cancelada' end;
 if v.outcome_payload=p_payload and v.status=target_status and v.scheduled_at=(p_payload->>'scheduled_at')::timestamptz then
  answer:=jsonb_build_object('visit_id',p_id,'revision',v.outcome_revision,'event_id',null,'task_id',null,'changed',false);
  insert into public.crm_visit_outcome_requests values(auth.uid(),p_request_id,p_id,request,answer);
  return answer;
 end if;
 scheduled:=(p_payload->>'scheduled_at')::timestamptz;
 occurred:=(p_payload->>'occurred_at')::timestamptz;
 due:=(p_payload->>'followup_due_at')::timestamptz;
 if scheduled is null or not isfinite(scheduled) or (outcome<>'rescheduled' and scheduled is distinct from v.scheduled_at)
 or (outcome='rescheduled' and scheduled=v.scheduled_at)
 or (outcome in ('completed','absent') and (occurred is null or not isfinite(occurred) or occurred>now()))
 or (outcome not in ('completed','absent') and occurred is not null)
 or ((due is null) <> (p_payload->>'followup_title' is null))
 or (due is not null and (not isfinite(due) or due<=now() or length(trim(p_payload->>'followup_title')) not between 1 and 200)) then
 raise exception 'Invalid dates or followup' using errcode='22023'; end if;
 target_status:=case outcome when 'confirmed' then 'confirmada' when 'completed' then 'realizada'
 when 'rescheduled' then 'remarcada' else 'cancelada' end;
 if v.status in ('realizada','cancelada') and (target_status<>v.status or scheduled<>v.scheduled_at) then
 raise exception 'Closed visit; create another appointment' using errcode='PT409'; end if;
 -- Exact no-ops were returned above; every remaining mutation creates one event.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('visit-outcome-schedule:'||auth.uid()::text,0));
  if (target_status not in ('realizada','cancelada') and exists(
   select 1 from public.visits x where x.broker_id=auth.uid() and x.id<>p_id and x.status not in ('realizada','cancelada')
   and date_trunc('minute',x.scheduled_at)=date_trunc('minute',scheduled)
   union all select 1 from public.tasks t where t.broker_id=auth.uid() and t.deleted_at is null and t.reserves_schedule and t.status<>'concluida'
   and date_trunc('minute',t.due_at)=date_trunc('minute',scheduled)))
   or (due is not null and (exists(select 1 from public.tasks t where t.broker_id=auth.uid() and t.deleted_at is null and t.reserves_schedule and t.status<>'concluida'
   and date_trunc('minute',t.due_at)=date_trunc('minute',due)) or exists(select 1 from public.visits x where x.broker_id=auth.uid()
   and x.id<>p_id and x.status not in ('realizada','cancelada') and date_trunc('minute',x.scheduled_at)=date_trunc('minute',due))
   or (target_status not in ('realizada','cancelada') and date_trunc('minute',scheduled)=date_trunc('minute',due)))) then
   raise exception 'Schedule conflict' using errcode='PT409'; end if;
  update public.visits set status=target_status,scheduled_at=scheduled,outcome_payload=p_payload where id=p_id returning * into v;
  select id into strict event_id from public.crm_visit_outcome_events where visit_id=p_id and revision=v.outcome_revision;
  if due is not null then
   insert into public.tasks(title,broker_id,client_id,property_id,due_at,visit_outcome_event_id)
   values(trim(p_payload->>'followup_title'),auth.uid(),v.client_id,v.property_id,due,event_id) returning id into task_id;
  end if;
  answer:=jsonb_build_object('visit_id',p_id,'revision',v.outcome_revision,'event_id',event_id,'task_id',task_id,'changed',true);
 insert into public.crm_visit_outcome_requests values(auth.uid(),p_request_id,p_id,request,answer);
 return answer;
end $$;

-- Provisioned only by a trusted database operator after external approval.
-- There is deliberately no authenticated/service-role approval RPC.
create table crm_private.meta_lead_approvals (
 page_id text not null check(page_id ~ '^[0-9]{1,30}$'),
 form_id text not null check(form_id ~ '^[0-9]{1,30}$'),
 owner_id uuid not null references auth.users(id),
 campaign_id bigint not null references public.crm_campaigns(id),
 enabled boolean not null default false,
 primary key(page_id,form_id)
);
alter table crm_private.meta_lead_approvals enable row level security;
revoke all on crm_private.meta_lead_approvals from public,anon,authenticated,service_role;
create function crm_private.meta_binding_approved(p_page text,p_form text,p_owner uuid,p_campaign bigint)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform 1 from crm_private.meta_lead_approvals a
 where a.page_id=p_page and a.form_id=p_form and a.owner_id=p_owner
 and a.campaign_id=p_campaign and a.enabled for share;
 return found;
end
$$;
revoke all on function crm_private.meta_binding_approved(text,text,uuid,bigint) from public,anon,authenticated,service_role;
alter table public.crm_lead_attributions drop constraint crm_lead_attributions_provenance_check;
alter table public.crm_lead_attributions add constraint crm_lead_attributions_provenance_check check(provenance in ('manual','meta_lead_ads'));
create table crm_private.meta_lead_bindings (
 page_id text not null check(page_id ~ '^[0-9]{1,30}$'),
 form_id text not null check(form_id ~ '^[0-9]{1,30}$'),
 campaign_id bigint not null references public.crm_campaigns(id),
 owner_id uuid not null references auth.users(id),
 approved_by uuid not null references auth.users(id),
 scope text not null check(scope in ('personal','company')),
 mode text not null check(mode in ('configured_owner','institutional_unassigned')),
 destination uuid references public.brokers(id),
 follow_up boolean not null default false,
 enabled boolean not null default false,
 updated_at timestamptz not null default now(),
 primary key(page_id,form_id)
);
create table crm_private.meta_lead_receipts (
 provider_lead_id text primary key check(provider_lead_id ~ '^[0-9]{1,30}$'),
 page_id text not null, form_id text not null,
 campaign_id bigint not null references public.crm_campaigns(id),
 lead_id bigint references public.leads(id),
 created_at timestamptz not null default now()
);
alter table crm_private.meta_lead_bindings enable row level security;
alter table crm_private.meta_lead_receipts enable row level security;
revoke all on crm_private.meta_lead_bindings,crm_private.meta_lead_receipts from public,anon,authenticated,service_role;

-- Explicit-ID counterpart to current_user_role()/can_manage_operations(). No JWT impersonation.
create function crm_private.meta_operations_actor(target uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.user_roles r join auth.users u on u.id=r.id
 where r.id=target and r.role in ('admin','manager') and r.disabled_at is null
 and (u.banned_until is null or u.banned_until<=now()))
$$;
revoke all on function crm_private.meta_operations_actor(uuid) from public,anon,authenticated,service_role;

create function public.crm_bind_meta_leads(page_id text,form_id text,target_campaign bigint,distribution_mode text,follow_up boolean default false,enabled boolean default false)
returns void language plpgsql security definer set search_path='' as $$
declare c public.crm_campaigns; actor uuid:=auth.uid();
begin
 if actor is null or not coalesce(public.can_manage_commercial(),false) then raise exception 'Denied' using errcode='42501';end if;
 select * into c from public.crm_campaigns where id=target_campaign for share;
 if not found or not crm_private.meta_binding_approved(page_id,form_id,actor,target_campaign)
 or c.owner_id<>actor or c.status<>'active' or c.platform<>'meta' or c.entry_channel<>'native_form' or c.objective<>'leads'
 or (c.scope='company' and not coalesce(public.can_manage_operations(),false))
 or (c.scope='personal' and not crm_private.eligible_broker(actor))
 or distribution_mode is null or distribution_mode not in ('configured_owner','institutional_unassigned')
 or (distribution_mode='institutional_unassigned' and (c.scope<>'company' or c.routing<>'institutional'))
 or (distribution_mode='configured_owner' and (c.routing<>'broker' or not coalesce(crm_private.eligible_broker(c.destination_broker_id),false)))
 then raise exception 'Denied' using errcode='42501';end if;
 -- A page/form cannot be stolen from another owner, including by management.
 insert into crm_private.meta_lead_bindings as b(page_id,form_id,campaign_id,owner_id,approved_by,scope,mode,destination,follow_up,enabled)
 values(page_id,form_id,c.id,actor,actor,c.scope,distribution_mode,c.destination_broker_id,follow_up,enabled)
 on conflict on constraint meta_lead_bindings_pkey do update set campaign_id=excluded.campaign_id,approved_by=actor,scope=excluded.scope,mode=excluded.mode,
 destination=excluded.destination,follow_up=excluded.follow_up,enabled=excluded.enabled,updated_at=now() where b.owner_id=actor;
 if not found then raise exception 'Denied' using errcode='42501';end if;
end $$;
revoke all on function public.crm_bind_meta_leads(text,text,bigint,text,boolean,boolean) from public,anon,service_role;
grant execute on function public.crm_bind_meta_leads(text,text,bigint,text,boolean,boolean) to authenticated;

create function public.crm_ingest_meta_lead(page_id text,form_id text,provider_lead_id text,contact_name text,contact_phone text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare b crm_private.meta_lead_bindings; c public.crm_campaigns; r crm_private.meta_lead_receipts;
 v_phone text:=public.crm_normalize_client_phone(contact_phone); result bigint; destination uuid; routing text;
begin
 if page_id is null or form_id is null or provider_lead_id is null or page_id !~ '^[0-9]{1,30}$' or form_id !~ '^[0-9]{1,30}$' or provider_lead_id !~ '^[0-9]{1,30}$'
 or contact_name is null or length(trim(contact_name)) not between 2 and 160 or contact_name ~ '[[:cntrl:]]' or v_phone is null
 then raise exception 'Invalid input' using errcode='22023';end if;
 select * into b from crm_private.meta_lead_bindings x where x.page_id=crm_ingest_meta_lead.page_id and x.form_id=crm_ingest_meta_lead.form_id and x.enabled for share;
 if not found or not crm_private.meta_binding_approved(page_id,form_id,b.owner_id,b.campaign_id) then raise exception 'Denied' using errcode='42501';end if;
 select * into c from public.crm_campaigns where id=b.campaign_id for share;
 if not found or c.status<>'active' or c.platform<>'meta' or c.objective<>'leads' or c.entry_channel<>'native_form'
 or c.owner_id<>b.owner_id or c.scope<>b.scope or c.destination_broker_id is distinct from b.destination
 or (c.scope='personal' and (not crm_private.eligible_broker(b.owner_id) or c.destination_broker_id<>b.owner_id))
 or (c.scope='company' and not crm_private.meta_operations_actor(b.approved_by))
 or (b.mode='configured_owner' and (c.routing<>'broker' or not coalesce(crm_private.eligible_broker(b.destination),false)))
 or (b.mode='institutional_unassigned' and (c.scope<>'company' or c.routing<>'institutional'))
 then raise exception 'Denied' using errcode='42501';end if;
 if c.property_id is not null and not exists(select 1 from public.properties p where p.id=c.property_id and p.deleted_at is null
 and (c.scope='company' or p.owner_id=b.owner_id or p.broker_id=b.owner_id)) then raise exception 'Denied' using errcode='42501';end if;
 insert into crm_private.meta_lead_receipts(provider_lead_id,page_id,form_id,campaign_id)
 values(provider_lead_id,page_id,form_id,c.id) on conflict do nothing;
 select * into r from crm_private.meta_lead_receipts x where x.provider_lead_id=crm_ingest_meta_lead.provider_lead_id for update;
 if r.page_id<>page_id or r.form_id<>form_id or r.campaign_id<>c.id then raise exception 'Event conflict' using errcode='22023';end if;
 if r.lead_id is not null then return jsonb_build_object('replayed',true);end if;
 destination:=case when b.mode='configured_owner' then b.destination else null end;
 -- Serialize canonical-phone collisions. Never merge or expose another portfolio.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_phone,0));
 if exists(select 1 from public.leads l where l.deleted_at is null and public.crm_normalize_client_phone(l.phone)=v_phone
 and l.origin_type=c.scope and l.broker_id is not distinct from destination) then
 raise exception 'Contact collision requires review' using errcode='22023';end if;
 insert into public.leads(name,phone,source,origin_detail,origin_type,broker_id,status,property_id,property_title,assigned_at)
 values(trim(contact_name),v_phone,'meta',c.name,c.scope,destination,'novo',c.property_id,(select title from public.properties where id=c.property_id),
 case when c.scope='company' and destination is not null then now() else null end) returning id into result;
 routing:=case when c.scope='personal' then 'personal' when destination is null then 'institutional_queue' else 'assigned' end;
 if c.scope='company' and destination is not null then
 insert into public.lead_assignments(lead_id,previous_broker_id,broker_id,assigned_by,reason) values(result,null,destination,b.approved_by,'Meta campaign binding');
 insert into public.lead_activities(lead_id,user_id,type,description) values(result,b.approved_by,'lead_assigned','Meta campaign binding');
 end if;
 insert into public.crm_lead_attributions(lead_id,campaign_id,campaign_name,platform,provenance,details,routing_result)
 values(result,c.id,c.name,'meta','meta_lead_ads',jsonb_build_object('utm_source','meta','utm_medium','lead_ads'),routing);
 if b.follow_up and destination is not null then
 insert into public.tasks(title,broker_id,lead_id,due_at,reserves_schedule) values('Primeiro contato',destination,result,now(),false);
 perform crm_private.emit_notification(destination,'meta-lead:'||provider_lead_id,'Novo lead atribuído','lead_atribuido','lead',result,'/admin/leads?lead='||result);
 end if;
 update crm_private.meta_lead_receipts x set lead_id=result where x.provider_lead_id=crm_ingest_meta_lead.provider_lead_id;
 return jsonb_build_object('replayed',false);
end $$;
revoke all on function public.crm_ingest_meta_lead(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.crm_ingest_meta_lead(text,text,text,text,text) to service_role;
commit;
