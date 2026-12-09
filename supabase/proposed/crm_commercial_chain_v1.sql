-- PROPOSED ONLY. After the historical migrations and crm_proposal_workflow_v1.sql.
-- Relation, immutable evidence and request receipts only; no duplicate commercial entities.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
create table public.crm_commercial_chains (
 proposal_id bigint primary key references public.proposals(id),
 owner_id uuid not null references auth.users(id),
 lead_id bigint references public.leads(id),
 negotiation_id bigint references public.negotiations(id),
 sale_id bigint unique references public.sales(id),
 proposal_revision bigint not null,
 negotiation_revision bigint,
 sale_revision integer,
 revision bigint not null check(revision>0),
 updated_at timestamptz not null default now(),
 check(lead_id is not null or (sale_id is null and negotiation_id is null)),
 check((sale_id is null)=(sale_revision is null)),
 check((negotiation_id is null)=(negotiation_revision is null))
);
create table public.crm_commercial_chain_events (
 id bigint generated always as identity primary key,
 owner_id uuid not null references auth.users(id),
 proposal_id bigint not null references public.proposals(id),
 revision bigint not null,
 action text not null check(action in ('link','unlink')),
 reason text not null check(length(trim(reason)) between 1 and 500),
 before_data jsonb,
 after_data jsonb not null,
 created_at timestamptz not null default now(),
 unique(proposal_id,revision)
);
create table public.crm_commercial_chain_receipts (
 owner_id uuid not null references auth.users(id), request_id uuid not null,
 body jsonb not null, result jsonb not null, primary key(owner_id,request_id)
);
create index commercial_chain_owner on public.crm_commercial_chains(owner_id,proposal_id);
create index commercial_chain_lead on public.crm_commercial_chains(lead_id) where lead_id is not null;
create index commercial_chain_negotiation on public.crm_commercial_chains(negotiation_id) where negotiation_id is not null;
create index commercial_chain_history on public.crm_commercial_chain_events(owner_id,proposal_id,id desc);
alter table public.crm_commercial_chains enable row level security;
alter table public.crm_commercial_chain_events enable row level security;
alter table public.crm_commercial_chain_receipts enable row level security;
revoke all on public.crm_commercial_chains,public.crm_commercial_chain_events,public.crm_commercial_chain_receipts from public,anon,authenticated;
create trigger commercial_chain_events_immutable before update or delete on public.crm_commercial_chain_events for each row execute function crm_private.proposal_workflow_append_only();
create trigger commercial_chain_receipts_immutable before update or delete on public.crm_commercial_chain_receipts for each row execute function crm_private.proposal_workflow_append_only();

-- Every call revalidates live ownership, including managers/admins. No portfolio grants.
create function public.crm_commercial_chain_command(p_request_id uuid,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=crm_private.proposal_workflow_actor(); p public.proposals; n public.negotiations; s public.sales;
 c public.crm_commercial_chains; old_data jsonb; receipt public.crm_commercial_chain_receipts;
 target bigint; lid bigint; nid bigint; sid bigint; result jsonb; op text;
begin
 if p_request_id is null or jsonb_typeof(p_payload) is distinct from 'object'
 or p_payload-array['action','proposal_id','lead_id','negotiation_id','sale_id','expected_revision','proposal_revision','negotiation_revision','sale_revision','reason']<>'{}'::jsonb
 then raise exception using errcode='22023',message='INVALID_COMMAND'; end if;
 target:=(p_payload->>'proposal_id')::bigint; lid:=(p_payload->>'lead_id')::bigint;
 nid:=(p_payload->>'negotiation_id')::bigint; sid:=(p_payload->>'sale_id')::bigint; op:=p_payload->>'action';
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text,9910));
 select * into p from public.proposals where id=target for update;
 if not found or p.broker_id is distinct from actor then raise exception using errcode='42501',message='Registro indisponivel.'; end if;
 perform crm_private.proposal_workflow_refs(actor,p.client_id,p.property_id);
 -- Validate supplied valid foreign IDs BEFORE any business conflict or receipt return.
 if lid is not null then
   perform 1 from public.leads where id=lid and broker_id=actor and deleted_at is null for share;
   if not found then raise exception using errcode='42501',message='Lead indisponivel.'; end if;
 end if;
 if nid is not null then
   select nn.* into n from public.negotiations nn join public.proposals pp on pp.id=nn.proposal_id where nn.id=nid and pp.broker_id=actor for update of nn;
   if not found then raise exception using errcode='42501',message='Negociacao indisponivel.'; end if;
 end if;
 if sid is not null then
   select * into s from public.sales where id=sid and broker_id=actor for update;
   if not found then raise exception using errcode='42501',message='Venda indisponivel.'; end if;
   perform crm_private.proposal_workflow_refs(actor,s.client_id,s.property_id);
 end if;
 select * into receipt from public.crm_commercial_chain_receipts where owner_id=actor and request_id=p_request_id;
 if found then
   if receipt.body is distinct from p_payload then raise exception using errcode='PT409',message='REQUEST_REUSED'; end if;
   return receipt.result;
 end if;
 if op is null or op not in ('link','unlink') or length(trim(coalesce(p_payload->>'reason',''))) not between 1 and 500
 then raise exception using errcode='22023',message='ACTION_REASON_REQUIRED'; end if;
 select * into c from public.crm_commercial_chains where proposal_id=target for update;
 old_data:=case when found then to_jsonb(c) end;
 if c.owner_id is not null and c.owner_id<>actor then raise exception using errcode='42501',message='Vinculo indisponivel.'; end if;
 if (p_payload->>'expected_revision')::bigint is distinct from coalesce(c.revision,0)
 or (p_payload->>'proposal_revision')::bigint is distinct from p.workflow_revision
 then raise exception using errcode='PT409',message='STALE_CHAIN_OR_PROPOSAL'; end if;
 if op='link' then
   if lid is null then raise exception using errcode='22023',message='LEAD_REQUIRED'; end if;
   if p.workflow_archived_at is not null then raise exception using errcode='PT409',message='PROPOSAL_ARCHIVED'; end if;
   if nid is not null and (n.proposal_id<>target or n.workflow_archived_at is not null) then raise exception using errcode='PT409',message='NEGOTIATION_MISMATCH'; end if;
   if nid is not null and (p_payload->>'negotiation_revision')::bigint is distinct from n.workflow_revision then raise exception using errcode='PT409',message='STALE_NEGOTIATION'; end if;
   if sid is not null then
     if p.status<>'aceita' then raise exception using errcode='PT409',message='ACCEPTED_PROPOSAL_REQUIRED'; end if;
     if s.client_id is distinct from p.client_id or s.property_id is distinct from p.property_id then raise exception using errcode='PT409',message='SALE_REFERENCES_MISMATCH'; end if;
     if (p_payload->>'sale_revision')::integer is distinct from s.revision then raise exception using errcode='PT409',message='STALE_SALE'; end if;
     if exists(select 1 from public.crm_commercial_chains where sale_id=sid and proposal_id<>target) then raise exception using errcode='PT409',message='SALE_ALREADY_LINKED'; end if;
   end if;
 else
   if lid is not null or nid is not null or sid is not null then raise exception using errcode='22023',message='UNLINK_WITHOUT_REFERENCES'; end if;
   if c.lead_id is null then raise exception using errcode='PT409',message='ALREADY_UNLINKED'; end if;
 end if;
 insert into public.crm_commercial_chains(proposal_id,owner_id,lead_id,negotiation_id,sale_id,proposal_revision,negotiation_revision,sale_revision,revision)
 values(target,actor,lid,nid,sid,p.workflow_revision,case when nid is not null then n.workflow_revision end,case when sid is not null then s.revision end,coalesce(c.revision,0)+1)
 on conflict(proposal_id) do update set lead_id=excluded.lead_id,negotiation_id=excluded.negotiation_id,sale_id=excluded.sale_id,
 proposal_revision=excluded.proposal_revision,negotiation_revision=excluded.negotiation_revision,sale_revision=excluded.sale_revision,revision=excluded.revision,updated_at=now()
 returning to_jsonb(crm_commercial_chains.*) into result;
 insert into public.crm_commercial_chain_events(owner_id,proposal_id,revision,action,reason,before_data,after_data)
 values(actor,target,(result->>'revision')::bigint,op,trim(p_payload->>'reason'),old_data,
 result||jsonb_build_object('proposal_snapshot',jsonb_build_object('status',p.status,'client_id',p.client_id,'property_id',p.property_id,'value',p.value,'terms',p.workflow_terms,'revision',p.workflow_revision),
 'sale_snapshot',case when sid is not null then jsonb_build_object('revision',s.revision,'value',s.value,'client_id',s.client_id,'property_id',s.property_id) end));
 insert into public.crm_commercial_chain_receipts values(actor,p_request_id,p_payload,result);
 return result;
exception when unique_violation then raise exception using errcode='PT409',message='SALE_ALREADY_LINKED';
end $$;

-- Bounded options and targeted history, not a private-portfolio reporting API.
create function public.crm_commercial_chain_load(p_proposal_id bigint default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=crm_private.proposal_workflow_actor(); result jsonb; k text; rows jsonb; total bigint; coverage jsonb:='{}';
begin
 if p_proposal_id is not null then
   if not exists(select 1 from public.proposals where id=p_proposal_id and broker_id=actor) then raise exception using errcode='42501',message='Registro indisponivel.'; end if;
   perform crm_private.proposal_workflow_refs(actor,p.client_id,p.property_id) from public.proposals p where p.id=p_proposal_id;
 end if;
 with eligible as (
 select p.* from public.proposals p join public.clients c on c.id=p.client_id join public.properties x on x.id=p.property_id
 where p.broker_id=actor and c.broker_id=actor and c.deleted_at is null and x.deleted_at is null and (x.owner_id=actor or x.broker_id=actor)
 ), own_sales as (
 select s.* from public.sales s join public.clients c on c.id=s.client_id join public.properties x on x.id=s.property_id
 where s.broker_id=actor and c.broker_id=actor and c.deleted_at is null and x.deleted_at is null and (x.owner_id=actor or x.broker_id=actor)
 )
 select jsonb_build_object('owner_id',actor,
 'proposals',coalesce((select jsonb_agg(to_jsonb(q)) from (select id,client_id,property_id,status,workflow_revision,workflow_archived_at from eligible order by (id=p_proposal_id) desc nulls last,id desc limit 100) q),'[]'),
 'leads',coalesce((select jsonb_agg(to_jsonb(q)) from (select id,name from public.leads where broker_id=actor and deleted_at is null order by id desc limit 100) q),'[]'),
 'sales',coalesce((select jsonb_agg(to_jsonb(q)) from (select id,client_id,property_id,revision,value from own_sales order by id desc limit 100) q),'[]'),
 'negotiations',coalesce((select jsonb_agg(to_jsonb(q)) from (select n.id,n.proposal_id,n.workflow_revision,n.workflow_archived_at from public.negotiations n join eligible p on p.id=n.proposal_id where p_proposal_id is null or p.id=p_proposal_id order by n.id desc limit 100) q),'[]'),
 'chain',(select to_jsonb(c) from public.crm_commercial_chains c join eligible p on p.id=c.proposal_id where c.owner_id=actor and c.proposal_id=p_proposal_id),
 'events',coalesce((select jsonb_agg(to_jsonb(q)) from (select e.id,e.revision,e.action,e.reason,e.before_data,e.after_data,e.created_at from public.crm_commercial_chain_events e join eligible p on p.id=e.proposal_id where e.owner_id=actor and e.proposal_id=p_proposal_id order by e.id desc limit 100) q),'[]'),
 'totals',jsonb_build_object('proposals',(select count(*) from eligible),'leads',(select count(*) from public.leads where broker_id=actor and deleted_at is null),'sales',(select count(*) from own_sales),
 'negotiations',(select count(*) from public.negotiations n join eligible p on p.id=n.proposal_id where p_proposal_id is null or p.id=p_proposal_id),
 'events',(select count(*) from public.crm_commercial_chain_events e join eligible p on p.id=e.proposal_id where e.owner_id=actor and e.proposal_id=p_proposal_id)),
 'financial',jsonb_build_object('confirmed_linked_sales',(select count(*) from public.crm_commercial_chains c join eligible p on p.id=c.proposal_id join own_sales s on s.id=c.sale_id
 join public.leads l on l.id=c.lead_id and l.broker_id=actor and l.deleted_at is null join public.sale_confirmations f on f.sale_id=s.id
 where c.owner_id=actor and p.status='aceita' and p.workflow_archived_at is null and c.proposal_revision=p.workflow_revision and c.sale_revision=s.revision and f.revision=s.revision and f.status='confirmed'
 and (c.negotiation_id is null or exists(select 1 from public.negotiations n where n.id=c.negotiation_id and n.proposal_id=p.id and n.workflow_revision=c.negotiation_revision and n.workflow_archived_at is null))),
 'cost_status','missing','roi',null)) into result;
 foreach k in array array['proposals','leads','sales','negotiations','events'] loop
 rows:=result->k; total:=(result->'totals'->>k)::bigint;
 coverage:=coverage||jsonb_build_object(k,jsonb_build_object('loaded',jsonb_array_length(rows),'total',total,'truncated',total>jsonb_array_length(rows)));
 end loop;
 return (result-'totals')||jsonb_build_object('coverage',coverage);
end $$;
revoke all on function public.crm_commercial_chain_command(uuid,jsonb),public.crm_commercial_chain_load(bigint) from public,anon,authenticated;
grant execute on function public.crm_commercial_chain_command(uuid,jsonb),public.crm_commercial_chain_load(bigint) to authenticated;
commit;
