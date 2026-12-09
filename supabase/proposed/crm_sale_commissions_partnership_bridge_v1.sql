-- OPTIONAL PROPOSAL ONLY. Apply locally AFTER commissions v1 AND partnerships v1.
-- Does not alter any pre-existing sales/client/partnership RLS or grants.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
alter table public.crm_sale_commissions add constraint commission_approved_agreement_version
 foreign key(partnership_id,partnership_version) references public.crm_partnership_versions(partnership_id,version);

create or replace function crm_private.commission_agreement(p_sale bigint,p_owner uuid,p_command jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare a public.crm_partnerships; s public.sales; percentage numeric;
begin
 if not (p_command ? 'partnership_id') then return '{}'::jsonb; end if;
 select * into a from public.crm_partnerships where id=(p_command->>'partnership_id')::uuid for share;
 select * into s from public.sales where id=p_sale;
 if a.id is null or a.status<>'active' or p_owner not in(a.owner_id,a.partner_id)
  or s.broker_id is distinct from p_owner or s.property_id is distinct from a.property_id
  or not crm_private.eligible_broker(a.owner_id) or not crm_private.eligible_broker(a.partner_id) then
  raise exception 'Approved partnership not authorized for sale' using errcode='42501'; end if;
 if (p_command->>'partnership_version')::integer is distinct from a.version then
  raise exception 'Partnership version changed' using errcode='PT409'; end if;
 select v.partner_percentage into percentage from public.crm_partnership_versions v
  where v.partnership_id=a.id and v.version=a.version;
 if percentage is null then raise exception 'Explicit approved split required' using errcode='22023'; end if;
 -- Verify actual bilateral and independent review evidence, not a browser assertion.
 if not exists(select 1 from public.crm_partnership_events e where e.partnership_id=a.id and e.version=a.version and e.action='approve' and e.actor_id=a.owner_id)
  or not exists(select 1 from public.crm_partnership_events e where e.partnership_id=a.id and e.version=a.version and e.action='accept' and e.actor_id=a.partner_id)
  or not exists(select 1 from public.crm_partnership_events e where e.partnership_id=a.id and e.version=a.version and e.action='review' and e.actor_id not in(a.owner_id,a.partner_id)) then
  raise exception 'Agreement consent evidence missing' using errcode='42501'; end if;
 return jsonb_build_object('partnership_id',a.id,'partnership_version',a.version,
  'partner_id',case when p_owner=a.owner_id then a.partner_id else a.owner_id end,
  'partner_percentage',case when p_owner=a.owner_id then percentage else 100-percentage end);
end $$;
revoke all on function crm_private.commission_agreement(bigint,uuid,jsonb) from public,anon,authenticated;
commit;
