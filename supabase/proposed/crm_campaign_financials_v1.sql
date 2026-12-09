-- PROPOSED ONLY. Requires campaign attribution, ad reporting, commercial chains and commissions.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
create index crm_attribution_campaign_lead on public.crm_lead_attributions(campaign_id,lead_id);
create function public.crm_campaign_financial_report(p_campaign bigint,p_since date,p_until date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare c public.crm_campaigns; account public.crm_ad_accounts; account_count int; cost numeric;
 leads_count bigint; sales_count bigint; buyers_count bigint; volume numeric; forecast numeric; receipts numeric;
 ambiguity bigint; unverified bigint; missing_commissions bigint; result jsonb; complete boolean:=false;
begin
 if auth.uid() is null or not public.can_manage_commercial() then raise exception 'Sessao necessaria' using errcode='42501'; end if;
 select * into c from public.crm_campaigns where id=p_campaign and
 ((scope='personal' and owner_id=auth.uid()) or (scope='company' and public.can_manage_operations()));
 if not found then raise exception 'Campanha indisponivel' using errcode='42501'; end if;
 if p_since is null or p_until is null or p_until<p_since or p_until-p_since>365 then raise exception 'Periodo invalido' using errcode='22023'; end if;
 -- Explicit provider IDs and scope must match exactly; names never establish attribution.
 select count(*) into account_count from public.crm_ad_accounts a where a.external_id=c.external_account_id
 and a.provider=c.platform and a.scope=c.scope and (c.scope='company' or a.owner_id=c.owner_id);
 if account_count=1 then
  select * into account from public.crm_ad_accounts a where a.external_id=c.external_account_id
  and a.provider=c.platform and a.scope=c.scope and (c.scope='company' or a.owner_id=c.owner_id);
  complete:=account.currency='BRL' and account.last_success_at is not null
   and p_since>=account.last_period_start and p_until<=account.last_period_end
   and (select count(*) from public.crm_campaigns other where other.platform=c.platform and other.scope=c.scope and (c.scope='company' or other.owner_id=c.owner_id) and other.external_account_id=c.external_account_id and other.external_campaign_id=c.external_campaign_id)=1
   and exists(select 1 from public.crm_ad_campaigns x where x.account_id=account.id and x.external_id=c.external_campaign_id);
  if coalesce(complete,false) then
   select coalesce(sum(spend_micros),0) into cost from public.crm_ad_daily
   where account_id=account.id and campaign_id=c.external_campaign_id and day between p_since and p_until;
  end if;
 end if;
 -- Keep historical acquisition cost/cohort; archived origins cannot verify live revenue.
 with cohort as (
  select distinct l.id from public.crm_lead_attributions a join public.leads l on l.id=a.lead_id
  where a.campaign_id=c.id and (l.created_at at time zone 'America/Fortaleza')::date between p_since and p_until
   and ((c.scope='personal' and l.broker_id=c.owner_id and l.origin_type='personal') or (c.scope='company' and l.origin_type='company'))
 ), linked as (
  select s.id,s.client_id,s.value,k.owner_id,s.revision,
   (select count(distinct a.campaign_id) from public.crm_lead_attributions a where a.lead_id=l.id) as attribution_count
  from cohort l join public.crm_commercial_chains k on k.lead_id=l.id
  join public.leads lead on lead.id=l.id and lead.broker_id=k.owner_id and lead.deleted_at is null
  join public.proposals p on p.id=k.proposal_id and p.broker_id=k.owner_id and p.workflow_revision=k.proposal_revision
   and p.workflow_archived_at is null and p.status='aceita'
  join public.sales s on s.id=k.sale_id and s.broker_id=k.owner_id and s.revision=k.sale_revision and s.client_id=p.client_id and s.property_id=p.property_id
  join public.clients cl on cl.id=s.client_id and cl.broker_id=k.owner_id and cl.deleted_at is null
  join public.properties pr on pr.id=s.property_id and pr.deleted_at is null and (pr.owner_id=k.owner_id or pr.broker_id=k.owner_id)
  join public.sale_confirmations sc on sc.sale_id=s.id and sc.revision=s.revision and sc.status='confirmed'
  where k.negotiation_id is null or exists(select 1 from public.negotiations n where n.id=k.negotiation_id and n.proposal_id=p.id and n.workflow_revision=k.negotiation_revision and n.workflow_archived_at is null)
 ), accepted as (select * from linked where attribution_count=1), ledger as (
  select x.* from public.crm_sale_commissions x join accepted s on s.id=x.sale_id and s.owner_id=x.owner_id
   where x.status='approved' and x.sale_revision=s.revision and x.currency='BRL'
 ), cash as (
  select coalesce(sum(case when m.kind='receipt' then m.cents when m.kind='reversal' and original.kind='receipt' then -m.cents else 0 end),0) cents
  from public.crm_sale_commission_movements m join ledger x on x.id=m.commission_id
  left join public.crm_sale_commission_movements original on original.id=m.reverses_id
 )
 select (select count(*) from cohort),(select count(*) from accepted),(select count(distinct client_id) from accepted),
  (select coalesce(sum(value),0) from accepted),(select coalesce(sum(total_cents),0) from ledger),(select cents from cash),
  (select count(*) from linked where attribution_count<>1),
  (select count(*) from public.crm_commercial_chains k join cohort l on l.id=k.lead_id where k.sale_id is not null and not exists(select 1 from linked x where x.id=k.sale_id)),
  (select count(*) from accepted s where not exists(select 1 from ledger x where x.sale_id=s.id))
 into leads_count,sales_count,buyers_count,volume,forecast,receipts,ambiguity,unverified,missing_commissions;
 result:=jsonb_build_object('campaign_id',c.id,'scope',c.scope,'since',p_since,'until',p_until,'currency','BRL',
 'cohort_leads',leads_count,'confirmed_sales',sales_count,'acquired_clients',buyers_count,'sales_volume',volume::text,
 'approved_commissions_cents',forecast::text,'net_recorded_receipts_cents',receipts::text,'ambiguous_sales_excluded',ambiguity,
 'unverified_sales_excluded',unverified,
 'sales_without_approved_commission',missing_commissions,'cost_complete',coalesce(complete,false),'spend_micros',cost::text,
 'cpl',case when cost is not null and leads_count>0 then round(cost/1000000/leads_count,2)::text end,
 'cac',case when cost is not null and buyers_count>0 and ambiguity=0 and unverified=0 then round(cost/1000000/buyers_count,2)::text end,
 'roas_recorded_commissions',case when cost>0 and missing_commissions=0 and ambiguity=0 and unverified=0 then round(receipts*10000/cost,4)::text end,
 'basis','lead_cohort_lifetime_confirmations','observed_at',now());
 return result;
end $$;
revoke all on function public.crm_campaign_financial_report(bigint,date,date) from public,anon,authenticated;
grant execute on function public.crm_campaign_financial_report(bigint,date,date) to authenticated;
commit;
