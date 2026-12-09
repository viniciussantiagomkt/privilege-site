-- PROPOSED ONLY. Apply AFTER crm_meta_lead_ingress_v1.sql; no external activation.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
alter table public.crm_lead_attributions drop constraint crm_lead_attributions_provenance_check;
alter table public.crm_lead_attributions add constraint crm_lead_attributions_provenance_check
 check(provenance in ('manual','meta_lead_ads','landing_form'));

create table crm_private.landing_capture_bindings (
 id uuid primary key default gen_random_uuid(),
 token_hash text unique not null check(token_hash ~ '^[a-f0-9]{64}$'),
 campaign_id bigint not null references public.crm_campaigns(id),
 owner_id uuid not null references auth.users(id),
 scope text not null check(scope in ('personal','company')),
 mode text not null check(mode in ('configured_owner','institutional_unassigned')),
 destination uuid references public.brokers(id),
 property_id bigint references public.properties(id),
 development_id bigint references public.developments(id),
 follow_up boolean not null default false,
 expires_at timestamptz not null,
 revoked_at timestamptz,
 created_at timestamptz not null default now(),
 check(expires_at>created_at and expires_at<=created_at+interval '90 days')
);
create table crm_private.landing_capture_receipts (
 action_id uuid primary key,
 binding_id uuid not null references crm_private.landing_capture_bindings(id),
 fingerprint text not null,
 proof_hash text unique not null check(proof_hash ~ '^[a-f0-9]{64}$'),
 consent_version text not null check(consent_version='contact-v1'),
 consented_at timestamptz not null default now(),
 lead_id bigint references public.leads(id)
);
alter table crm_private.landing_capture_bindings enable row level security;
alter table crm_private.landing_capture_receipts enable row level security;
revoke all on crm_private.landing_capture_bindings,crm_private.landing_capture_receipts from public,anon,authenticated,service_role;

create type crm_private.trusted_capture_context as (
 campaign_id bigint,owner_id uuid,scope text,mode text,destination uuid,
 follow_up boolean,binding_id uuid,approver uuid
);

-- Resolve only typed binding namespaces. Never accepts an arbitrary campaign/actor.
create function crm_private.resolve_trusted_capture(provenance text,binding_key text)
returns crm_private.trusted_capture_context language plpgsql security definer set search_path='' as $$
declare ctx crm_private.trusted_capture_context; c public.crm_campaigns;
 m crm_private.meta_lead_bindings; l crm_private.landing_capture_bindings;
begin
 if provenance='meta_lead_ads' then
  select * into m from crm_private.meta_lead_bindings b where b.page_id||':'||b.form_id=binding_key and b.enabled for share;
  if not found or not crm_private.meta_binding_approved(m.page_id,m.form_id,m.owner_id,m.campaign_id) then raise exception 'Binding unavailable' using errcode='42501';end if;
  ctx:=(m.campaign_id,m.owner_id,m.scope,m.mode,m.destination,m.follow_up,null,m.approved_by);
 elsif provenance='landing_form' and binding_key ~ '^[a-f0-9]{64}$' then
  select * into l from crm_private.landing_capture_bindings b where b.token_hash=binding_key and b.revoked_at is null and b.expires_at>now() for share;
  if not found then raise exception 'Binding unavailable' using errcode='42501';end if;
  ctx:=(l.campaign_id,l.owner_id,l.scope,l.mode,l.destination,l.follow_up,l.id,l.owner_id);
 else raise exception 'Binding unavailable' using errcode='42501';end if;
 select * into c from public.crm_campaigns where id=ctx.campaign_id for share;
 if not found or c.status<>'active' or c.objective<>'leads' or c.owner_id<>ctx.owner_id or c.scope<>ctx.scope
 or c.destination_broker_id is distinct from ctx.destination
 or (provenance='meta_lead_ads' and (c.platform<>'meta' or c.entry_channel<>'native_form'))
 or (provenance='landing_form' and (c.entry_channel<>'site' or c.property_id is distinct from l.property_id or c.development_id is distinct from l.development_id))
 or (ctx.scope='personal' and (not crm_private.eligible_broker(ctx.owner_id) or c.destination_broker_id is distinct from ctx.owner_id))
 or (ctx.scope='company' and (not crm_private.meta_operations_actor(ctx.owner_id) or not crm_private.meta_operations_actor(ctx.approver)))
 or (ctx.mode='configured_owner' and (c.routing<>'broker' or not coalesce(crm_private.eligible_broker(ctx.destination),false)))
 or (ctx.mode='institutional_unassigned' and (ctx.scope<>'company' or c.routing<>'institutional'))
 then raise exception 'Binding unavailable' using errcode='42501';end if;
 if c.property_id is not null and not exists(select 1 from public.properties p where p.id=c.property_id and p.deleted_at is null
 and (ctx.scope='company' or p.owner_id=ctx.owner_id or p.broker_id=ctx.owner_id)
 and (provenance='meta_lead_ads' or (p.publish_on_site and p.available_for_campaigns and p.workflow_status in ('aprovado','publicado') and p.status='ativo')))
 then raise exception 'Binding unavailable' using errcode='42501';end if;
 if c.development_id is not null and not exists(select 1 from public.developments d where d.id=c.development_id)
 then raise exception 'Binding unavailable' using errcode='42501';end if;
 return ctx;
end $$;
revoke all on function crm_private.resolve_trusted_capture(text,text) from public,anon,authenticated,service_role;

-- Owner opt-in. Random capability is generated in the server helper; only its hash enters SQL.
create function public.crm_create_landing_binding(target_campaign bigint,capability_hash text,expires_at timestamptz,distribution_mode text,follow_up boolean default false)
returns uuid language plpgsql security definer set search_path='' as $$
declare c public.crm_campaigns; result uuid; actor uuid:=auth.uid();
begin
 if actor is null or not coalesce(public.can_manage_commercial(),false) then raise exception 'Denied' using errcode='42501';end if;
 select * into c from public.crm_campaigns where id=target_campaign for share;
 if not found or c.owner_id<>actor or c.status<>'active' or c.objective<>'leads' or c.entry_channel<>'site'
 or (c.scope='company' and not coalesce(public.can_manage_operations(),false))
 or (c.scope='personal' and not crm_private.eligible_broker(actor))
 or distribution_mode is null or distribution_mode not in ('configured_owner','institutional_unassigned')
 or (distribution_mode='configured_owner' and (c.routing<>'broker' or not coalesce(crm_private.eligible_broker(c.destination_broker_id),false)))
 or (distribution_mode='institutional_unassigned' and (c.scope<>'company' or c.routing<>'institutional'))
 then raise exception 'Denied' using errcode='42501';end if;
 if capability_hash is null or capability_hash !~ '^[a-f0-9]{64}$' or expires_at is null or expires_at<=now() or expires_at>now()+interval '90 days' or follow_up is null
 then raise exception 'Invalid binding' using errcode='22023';end if;
 insert into crm_private.landing_capture_bindings(token_hash,campaign_id,owner_id,scope,mode,destination,property_id,development_id,follow_up,expires_at)
 values(capability_hash,c.id,actor,c.scope,distribution_mode,c.destination_broker_id,c.property_id,c.development_id,follow_up,expires_at) returning id into result;
 perform crm_private.resolve_trusted_capture('landing_form',capability_hash);
 return result;
end $$;

create function public.crm_revoke_landing_binding(target_binding uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not coalesce(public.can_manage_commercial(),false) then raise exception 'Denied' using errcode='42501';end if;
 update crm_private.landing_capture_bindings set revoked_at=coalesce(revoked_at,now()) where id=target_binding and owner_id=auth.uid();
 if not found then raise exception 'Denied' using errcode='42501';end if;
end $$;

create function public.crm_list_landing_bindings(target_campaign bigint) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'campaign_id',b.campaign_id,'mode',b.mode,'follow_up',b.follow_up,
 'created_at',b.created_at,'expires_at',b.expires_at,'revoked_at',b.revoked_at) order by b.created_at desc),'[]'::jsonb)
 from crm_private.landing_capture_bindings b where b.campaign_id=target_campaign and b.owner_id=auth.uid() and public.can_manage_commercial()
$$;
revoke all on function public.crm_create_landing_binding(bigint,text,timestamptz,text,boolean),public.crm_revoke_landing_binding(uuid),public.crm_list_landing_bindings(bigint) from public,anon,service_role;
grant execute on function public.crm_create_landing_binding(bigint,text,timestamptz,text,boolean),public.crm_revoke_landing_binding(uuid),public.crm_list_landing_bindings(bigint) to authenticated;

-- Anonymous read is narrowly projected. No campaign name, IDs, contacts, owner,
-- private property fields, development records or capability hashes are returned.
create function public.crm_read_campaign_landing(capability_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare ctx crm_private.trusted_capture_context; c public.crm_campaigns;
begin
 ctx:=crm_private.resolve_trusted_capture('landing_form',capability_hash);
 select * into c from public.crm_campaigns where id=ctx.campaign_id;
 return jsonb_build_object('subject',case when c.property_id is not null then 'property' when c.development_id is not null then 'development' else 'general' end,
 'title',case when c.property_id is not null then (select left(title,160) from public.properties where id=c.property_id)
 when c.development_id is not null then 'Empreendimentos' else 'Imóveis' end);
exception when insufficient_privilege then return null;
end $$;
revoke all on function public.crm_read_campaign_landing(text) from public;
grant execute on function public.crm_read_campaign_landing(text) to anon,authenticated,service_role;

create function crm_private.capture_trusted_campaign_lead(provenance text,binding_key text,event_id text,contact_name text,contact_phone text,attribution jsonb,consent boolean,proof_hash text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare ctx crm_private.trusted_capture_context; c public.crm_campaigns; mr crm_private.meta_lead_receipts; lr crm_private.landing_capture_receipts;
 v_phone text:=public.crm_normalize_client_phone(contact_phone); v_name text:=trim(contact_name); details jsonb; fingerprint text;
 result bigint; route_result text; dest uuid;
begin
 if v_name is null or length(v_name) not between 2 and 160 or v_name ~ '[[:cntrl:]]' or v_phone is null then raise exception 'Invalid contact' using errcode='22023';end if;
 ctx:=crm_private.resolve_trusted_capture(provenance,binding_key);
 select * into c from public.crm_campaigns where id=ctx.campaign_id;
 if provenance='landing_form' then
  if consent is distinct from true or proof_hash is null or proof_hash !~ '^[a-f0-9]{64}$' or event_id is null
  or event_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  or jsonb_typeof(attribution) is distinct from 'object' then raise exception 'Invalid capture' using errcode='22023';end if;
  if exists(select 1 from jsonb_each(attribution) e where e.key not in ('utm_source','utm_medium','utm_campaign','utm_content','utm_term')
  or jsonb_typeof(e.value)<>'string' or length(e.value#>>'{}')>256 or (e.value#>>'{}') ~ '[[:cntrl:]]') then raise exception 'Invalid attribution' using errcode='22023';end if;
  select coalesce(jsonb_object_agg(e.key,trim(e.value#>>'{}')),'{}'::jsonb) into details from jsonb_each(attribution) e where trim(e.value#>>'{}')<>'';
  fingerprint:=encode(sha256(convert_to(jsonb_build_object('binding',ctx.binding_id,'name',v_name,'phone',v_phone,'details',details,'consent','contact-v1')::text,'UTF8')),'hex');
  insert into crm_private.landing_capture_receipts(action_id,binding_id,fingerprint,proof_hash,consent_version)
  values(event_id::uuid,ctx.binding_id,fingerprint,proof_hash,'contact-v1') on conflict(action_id) do nothing;
  select * into lr from crm_private.landing_capture_receipts r where r.action_id=event_id::uuid for update;
  if lr.binding_id<>ctx.binding_id or lr.fingerprint<>fingerprint then raise exception 'Event conflict' using errcode='22023';end if;
  if lr.lead_id is not null then return jsonb_build_object('replayed',true);end if;
 elsif provenance='meta_lead_ads' then
  if event_id is null or event_id !~ '^[0-9]{1,30}$' then raise exception 'Invalid event' using errcode='22023';end if;
  details:=jsonb_build_object('utm_source','meta','utm_medium','lead_ads');
  insert into crm_private.meta_lead_receipts(provider_lead_id,page_id,form_id,campaign_id)
  values(event_id,split_part(binding_key,':',1),split_part(binding_key,':',2),ctx.campaign_id) on conflict do nothing;
  select * into mr from crm_private.meta_lead_receipts r where r.provider_lead_id=event_id for update;
  if mr.page_id||':'||mr.form_id<>binding_key or mr.campaign_id<>ctx.campaign_id then raise exception 'Event conflict' using errcode='22023';end if;
  if mr.lead_id is not null then return jsonb_build_object('replayed',true);end if;
 else raise exception 'Denied' using errcode='42501';end if;
 dest:=case when ctx.mode='configured_owner' then ctx.destination else null end;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_phone,0));
 if exists(select 1 from public.leads l where l.deleted_at is null and public.crm_normalize_client_phone(l.phone)=v_phone
 and l.origin_type=ctx.scope and l.broker_id is not distinct from dest) then raise exception 'Contact collision requires review' using errcode='22023';end if;
 insert into public.leads(name,phone,source,origin_detail,origin_type,broker_id,status,property_id,property_title,assigned_at)
 values(v_name,v_phone,case when provenance='meta_lead_ads' then 'meta' else 'site' end,c.name,ctx.scope,dest,'novo',c.property_id,
 (select title from public.properties where id=c.property_id),case when ctx.scope='company' and dest is not null then now() else null end) returning id into result;
 route_result:=case when ctx.scope='personal' then 'personal' when dest is null then 'institutional_queue' else 'assigned' end;
 if ctx.scope='company' and dest is not null then
  insert into public.lead_assignments(lead_id,previous_broker_id,broker_id,assigned_by,reason) values(result,null,dest,ctx.approver,'Trusted campaign binding');
  insert into public.lead_activities(lead_id,user_id,type,description) values(result,ctx.approver,'lead_assigned','Trusted campaign binding');
 end if;
 insert into public.crm_lead_attributions(lead_id,campaign_id,campaign_name,platform,provenance,details,routing_result)
 values(result,c.id,c.name,c.platform,provenance,details,route_result);
 if ctx.follow_up and dest is not null then
  insert into public.tasks(title,broker_id,lead_id,due_at,reserves_schedule) values('Primeiro contato',dest,result,now(),false);
  perform crm_private.emit_notification(dest,case when provenance='meta_lead_ads' then 'meta-lead:' else 'landing-lead:' end||event_id,'Novo lead atribuído','lead_atribuido','lead',result,'/admin/leads?lead='||result);
 end if;
 if provenance='landing_form' then update crm_private.landing_capture_receipts r set lead_id=result where r.action_id=event_id::uuid;
 else update crm_private.meta_lead_receipts r set lead_id=result where r.provider_lead_id=event_id;end if;
 return jsonb_build_object('replayed',false);
end $$;
revoke all on function crm_private.capture_trusted_campaign_lead(text,text,text,text,text,jsonb,boolean,text) from public,anon,authenticated,service_role;

create function public.crm_capture_landing_lead(capability_hash text,action_id uuid,contact_name text,contact_phone text,attribution jsonb,consent boolean,proof_hash text)
returns jsonb language sql security definer set search_path='' as $$
 select crm_private.capture_trusted_campaign_lead('landing_form',capability_hash,action_id::text,contact_name,contact_phone,attribution,consent,proof_hash)
$$;
revoke all on function public.crm_capture_landing_lead(text,uuid,text,text,jsonb,boolean,text) from public,anon,authenticated;
grant execute on function public.crm_capture_landing_lead(text,uuid,text,text,jsonb,boolean,text) to service_role;

-- Same Meta API and receipts, now using the same trusted transaction. Original file unchanged.
create or replace function public.crm_ingest_meta_lead(page_id text,form_id text,provider_lead_id text,contact_name text,contact_phone text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if page_id is null or form_id is null or page_id !~ '^[0-9]{1,30}$' or form_id !~ '^[0-9]{1,30}$' then raise exception 'Invalid binding' using errcode='22023';end if;
 return crm_private.capture_trusted_campaign_lead('meta_lead_ads',page_id||':'||form_id,provider_lead_id,contact_name,contact_phone,'{}'::jsonb,false,null);
end $$;
revoke all on function public.crm_ingest_meta_lead(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.crm_ingest_meta_lead(text,text,text,text,text) to service_role;
commit;
