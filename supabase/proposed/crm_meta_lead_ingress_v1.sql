-- PROPOSED ONLY. No remote application authorized.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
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
 if not found or c.owner_id<>actor or c.status<>'active' or c.platform<>'meta' or c.entry_channel<>'native_form' or c.objective<>'leads'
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
 if not found then raise exception 'Denied' using errcode='42501';end if;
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
 insert into public.tasks(title,broker_id,lead_id,due_at) values('Primeiro contato',destination,result,now());
 perform crm_private.emit_notification(destination,'meta-lead:'||provider_lead_id,'Novo lead atribuído','lead_atribuido','lead',result,'/admin/leads?lead='||result);
 end if;
 update crm_private.meta_lead_receipts x set lead_id=result where x.provider_lead_id=crm_ingest_meta_lead.provider_lead_id;
 return jsonb_build_object('replayed',false);
end $$;
revoke all on function public.crm_ingest_meta_lead(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.crm_ingest_meta_lead(text,text,text,text,text) to service_role;
commit;
