-- PROPOSAL ONLY: not part of the active migration chain. No remote execution.
-- Requires existing sales/revision, sale_confirmations and commercial role helpers.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table public.crm_sale_commissions (
 id uuid primary key default gen_random_uuid(),
 sale_id bigint not null unique references public.sales(id),
 owner_id uuid not null references auth.users(id),
 beneficiary_id uuid not null references auth.users(id),
 partner_id uuid references auth.users(id),
 partnership_id uuid,
 partnership_version integer,
 partner_percentage numeric(5,2),
 currency text not null check (currency = 'BRL'),
 total_cents numeric not null check (total_cents between 1 and 99999999999999 and total_cents = trunc(total_cents)),
 base_cents numeric not null check (base_cents >= total_cents and base_cents = trunc(base_cents)),
 sale_revision integer not null,
 revision integer not null default 1,
 plan integer not null default 1,
 status text not null check (status in ('forecast','approved','cancelled')),
 created_at timestamptz not null default now(),
 check (owner_id = beneficiary_id),
 check ((partner_id is null and partnership_id is null and partnership_version is null and partner_percentage is null)
  or (partner_id is not null and partner_id<>owner_id and partnership_id is not null and partnership_version is not null
   and partnership_version>0 and partner_percentage is not null and partner_percentage between 0 and 100))
);
create index crm_sale_commissions_owner on public.crm_sale_commissions(owner_id,id);
create table public.crm_sale_commission_installments (
 id uuid primary key default gen_random_uuid(),
 commission_id uuid not null references public.crm_sale_commissions(id),
 plan integer not null,
 ordinal integer not null check (ordinal between 1 and 60),
 due_date date not null,
 cents numeric not null check (cents between 1 and 99999999999999 and cents = trunc(cents)),
 unique(commission_id,plan,ordinal)
);
create table public.crm_sale_commission_movements (
 id uuid primary key default gen_random_uuid(),
 commission_id uuid not null references public.crm_sale_commissions(id),
 installment_id uuid not null references public.crm_sale_commission_installments(id),
 beneficiary_id uuid not null references auth.users(id),
 kind text not null check (kind in ('receipt','payment','reversal')),
 cents numeric not null check (cents between 1 and 99999999999999 and cents = trunc(cents)),
 reverses_id uuid references public.crm_sale_commission_movements(id),
 actor_id uuid not null references auth.users(id),
 reason text not null check (length(reason) between 1 and 500),
 created_at timestamptz not null default now(),
 check ((kind = 'reversal') = (reverses_id is not null))
);
create table public.crm_sale_commission_shares (
 installment_id uuid not null references public.crm_sale_commission_installments(id),
 commission_id uuid not null references public.crm_sale_commissions(id),
 beneficiary_id uuid not null references auth.users(id),
 cents numeric not null check(cents between 0 and 99999999999999 and cents=trunc(cents)),
 primary key(installment_id,beneficiary_id)
);
create index crm_sale_commission_movements_ledger on public.crm_sale_commission_movements(commission_id,installment_id);
create index crm_sale_commission_movements_reverse on public.crm_sale_commission_movements(reverses_id);
create table public.crm_sale_commission_history (
 id bigint generated always as identity primary key,
 commission_id uuid not null references public.crm_sale_commissions(id),
 actor_id uuid not null references auth.users(id),
 request_id uuid not null,
 revision integer not null,
 command jsonb not null,
 result jsonb not null,
 snapshot jsonb not null,
 created_at timestamptz not null default now(),
 unique(actor_id,request_id), unique(commission_id,revision)
);
create function crm_private.commission_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
 raise exception 'Append-only commission history' using errcode='42501';
end $$;
create trigger commission_installment_immutable before update or delete on public.crm_sale_commission_installments for each row execute function crm_private.commission_immutable();
create trigger commission_movement_immutable before update or delete on public.crm_sale_commission_movements for each row execute function crm_private.commission_immutable();
create trigger commission_history_immutable before update or delete on public.crm_sale_commission_history for each row execute function crm_private.commission_immutable();
create trigger commission_shares_immutable before update or delete on public.crm_sale_commission_shares for each row execute function crm_private.commission_immutable();

alter table public.crm_sale_commissions enable row level security;
alter table public.crm_sale_commission_installments enable row level security;
alter table public.crm_sale_commission_movements enable row level security;
alter table public.crm_sale_commission_history enable row level security;
alter table public.crm_sale_commission_shares enable row level security;
create policy commission_owner on public.crm_sale_commissions for select to authenticated
 using (public.can_manage_commercial() and auth.uid() in(owner_id,partner_id));
create policy commission_installment_owner on public.crm_sale_commission_installments for select to authenticated
 using (exists(select 1 from public.crm_sale_commissions c where c.id=commission_id));
create policy commission_movement_owner on public.crm_sale_commission_movements for select to authenticated
 using (exists(select 1 from public.crm_sale_commissions c where c.id=commission_id));
create policy commission_history_owner on public.crm_sale_commission_history for select to authenticated
 using (exists(select 1 from public.crm_sale_commissions c where c.id=commission_id));
create policy commission_shares_owner on public.crm_sale_commission_shares for select to authenticated
 using (exists(select 1 from public.crm_sale_commissions c where c.id=commission_id));
revoke all on public.crm_sale_commissions, public.crm_sale_commission_installments,
 public.crm_sale_commission_movements, public.crm_sale_commission_history,public.crm_sale_commission_shares from public,anon,authenticated;
grant select on public.crm_sale_commissions, public.crm_sale_commission_installments,
 public.crm_sale_commission_movements, public.crm_sale_commission_history,public.crm_sale_commission_shares to authenticated;
revoke all on sequence public.crm_sale_commission_history_id_seq from public,anon,authenticated;
revoke all on function crm_private.commission_immutable() from public,anon,authenticated;

-- Exact integer strings only; reject fractions rather than round negotiated amounts.
create function crm_private.commission_cents(v text) returns numeric
language plpgsql immutable set search_path = '' as $$
begin
 if v is null or v !~ '^[1-9][0-9]{0,13}$' then
  raise exception 'Positive integer cents required' using errcode='22023';
 end if;
 return v::numeric;
end $$;
revoke all on function crm_private.commission_cents(text) from public,anon,authenticated;

-- Fail-closed extension point. Only the separately reviewed bridge replaces this.
create function crm_private.commission_agreement(p_sale bigint,p_owner uuid,p_command jsonb) returns jsonb
language plpgsql set search_path='' as $$
begin
 if p_command ? 'partnership_id' then raise exception 'Approved partnership bridge required' using errcode='42501'; end if;
 return '{}'::jsonb;
end $$;
revoke all on function crm_private.commission_agreement(bigint,uuid,jsonb) from public,anon,authenticated;

create function public.crm_sale_commission_command(p_request_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 c public.crm_sale_commissions; s public.sales; h public.crm_sale_commission_history;
 i public.crm_sale_commission_installments; m public.crm_sale_commission_movements;
 op text := p_command->>'op'; amount numeric; total numeric; r numeric; paid numeric;
 reversed numeric; item jsonb; n integer := 0; sum_cents numeric := 0;
 result jsonb; movement uuid; reason text := btrim(p_command->>'reason');
 agreement jsonb; beneficiary uuid; share_cap numeric; partner_cents numeric; cumulative numeric:=0; previous_partner numeric:=0;
begin
 if auth.uid() is null or not public.can_manage_commercial() then
  raise exception 'Not authorized' using errcode='42501';
 end if;
 if p_request_id is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>20000 then
  raise exception 'Invalid command' using errcode='22023';
 end if;
 -- A repeated key is serialized before looking up its immutable result.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(auth.uid()::text||p_request_id::text,0));
 if op='create' then
  select * into s from public.sales where id=(p_command->>'sale_id')::bigint for update;
  if not found or s.broker_id is distinct from auth.uid() then
   raise exception 'Sale not authorized' using errcode='42501';
  end if;
 else
  select * into c from public.crm_sale_commissions where id=(p_command->>'id')::uuid;
  if not found or (auth.uid() is distinct from c.owner_id and auth.uid() is distinct from c.partner_id and not public.can_manage_operations()) then
   raise exception 'Commission not authorized' using errcode='42501';
  end if;
  -- Same lock order for all commands, including concurrent create/revise.
  select * into s from public.sales where id=c.sale_id for update;
  select * into c from public.crm_sale_commissions where id=c.id for update;
 end if;
 select * into h from public.crm_sale_commission_history where actor_id=auth.uid() and request_id=p_request_id;
 if found then
  if h.command is distinct from p_command then raise exception 'Idempotency key reused' using errcode='PT409'; end if;
  return h.result;
 end if;
 if reason is null or length(reason) not between 1 and 500 then
  raise exception 'Reason required' using errcode='22023';
 end if;
 if op='create' and exists(select 1 from public.crm_sale_commissions where sale_id=s.id) then
  raise exception 'Sale already has a ledger' using errcode='PT409'; end if;
 if c.id is not null and op not in ('reverse','cancel') and c.revision>=500 then
  raise exception 'Ledger capacity reached; only reconciliation remains' using errcode='54000';
 end if;
 if op is null or op not in ('create','revise','approve','receipt','payment','reverse','cancel') then
  raise exception 'Unknown command' using errcode='22023';
 end if;
 if c.id is not null and auth.uid()=c.partner_id and op not in ('receipt','reverse') then
  raise exception 'Partner may only record own receipts' using errcode='42501';
 end if;
 if op<>'create' and ((p_command->>'expected_revision')::integer is distinct from c.revision) then
  raise exception 'Commission changed; reload' using errcode='PT409';
 end if;
 if op not in ('reverse','cancel') then
  if (p_command->>'sale_revision')::integer is distinct from s.revision then
   raise exception 'Sale changed; reload' using errcode='PT409';
  end if;
  if op not in ('create','revise') and c.sale_revision<>s.revision then
   raise exception 'Terms refer to old sale revision' using errcode='PT409';
  end if;
 end if;
 if op='create' or op='revise' then
  if s.broker_id is distinct from auth.uid() or (op='revise' and c.owner_id<>auth.uid()) then
   raise exception 'Only sale owner negotiates' using errcode='42501';
  end if;
  if op='revise' and (c.status='cancelled' or exists (
   select 1 from public.crm_sale_commission_movements where commission_id=c.id
   group by commission_id having sum(case when kind='reversal' then -cents else cents end)<>0
  )) then raise exception 'Reverse all balances before revision' using errcode='22023'; end if;
  if p_command ? 'beneficiary_id' then raise exception 'Beneficiary belongs on movements only' using errcode='42501'; end if;
  agreement:=crm_private.commission_agreement(s.id,auth.uid(),p_command);
  if op='revise' and c.partnership_id is not null and
   (agreement->>'partnership_id')::uuid is distinct from c.partnership_id then
   raise exception 'Historical participants are permanent' using errcode='42501'; end if;
  total := crm_private.commission_cents(p_command->>'total_cents');
  if p_command->>'currency' is distinct from 'BRL' or s.value is null or s.value<=0 or total>s.value*100 then
   raise exception 'Invalid currency or negotiated total' using errcode='22023';
  end if;
  if jsonb_typeof(p_command->'installments') is distinct from 'array'
   or jsonb_array_length(p_command->'installments') not between 1 and 60 then
   raise exception 'One to sixty installments required' using errcode='22023'; end if;
  if op='create' then
   insert into public.crm_sale_commissions(sale_id,owner_id,beneficiary_id,partner_id,partnership_id,partnership_version,partner_percentage,currency,total_cents,base_cents,sale_revision,status)
   values(s.id,auth.uid(),auth.uid(),(agreement->>'partner_id')::uuid,(agreement->>'partnership_id')::uuid,
    (agreement->>'partnership_version')::integer,(agreement->>'partner_percentage')::numeric,'BRL',total,trunc(s.value*100),s.revision,'forecast') returning * into c;
  else
   update public.crm_sale_commissions set total_cents=total,base_cents=trunc(s.value*100),sale_revision=s.revision,
    revision=revision+1,plan=plan+1,status='forecast',partner_id=(agreement->>'partner_id')::uuid,
    partnership_id=(agreement->>'partnership_id')::uuid,partnership_version=(agreement->>'partnership_version')::integer,
    partner_percentage=(agreement->>'partner_percentage')::numeric where id=c.id returning * into c;
  end if;
  for item in select value from jsonb_array_elements(p_command->'installments') loop
   n:=n+1; amount:=crm_private.commission_cents(item->>'cents'); sum_cents:=sum_cents+amount;
   if item->>'due_date' is null or (item->>'due_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'Due date required' using errcode='22023'; end if;
   insert into public.crm_sale_commission_installments(commission_id,plan,ordinal,due_date,cents)
    values(c.id,c.plan,n,(item->>'due_date')::date,amount) returning * into i;
   cumulative:=cumulative+amount;
   partner_cents:=round(cumulative*coalesce(c.partner_percentage,0)/100)-previous_partner;
   previous_partner:=previous_partner+partner_cents;
   insert into public.crm_sale_commission_shares(installment_id,commission_id,beneficiary_id,cents)
    values(i.id,c.id,c.owner_id,amount-partner_cents);
   if c.partner_id is not null then
    insert into public.crm_sale_commission_shares(installment_id,commission_id,beneficiary_id,cents)
     values(i.id,c.id,c.partner_id,partner_cents);
   end if;
  end loop;
  if sum_cents<>total then raise exception 'Installments must sum exactly to negotiated total' using errcode='22023'; end if;
 else
  if c.status='cancelled' then raise exception 'Ledger cancelled' using errcode='22023'; end if;
  if op='approve' then
   if not public.can_manage_operations() or auth.uid() in(c.owner_id,c.partner_id) then
    raise exception 'Independent controller required' using errcode='42501'; end if;
   if c.status<>'forecast' or not exists(select 1 from public.sale_confirmations sc
    where sc.sale_id=s.id and sc.revision=s.revision and sc.status='confirmed') then
    raise exception 'Current sale confirmation required' using errcode='22023'; end if;
   if c.partnership_id is not null then
    agreement:=crm_private.commission_agreement(s.id,c.owner_id,jsonb_build_object('partnership_id',c.partnership_id,'partnership_version',c.partnership_version));
   end if;
   c.status:='approved';
  elsif op='cancel' then
   if exists(select 1 from public.crm_sale_commission_movements where commission_id=c.id
    group by commission_id having sum(case when kind='reversal' then -cents else cents end)<>0) then
    raise exception 'Reverse balances before cancellation' using errcode='22023'; end if;
   c.status:='cancelled';
  else
   amount:=crm_private.commission_cents(p_command->>'cents');
   if op='payment' and not public.can_manage_operations() then
    raise exception 'Controller required' using errcode='42501'; end if;
   if op='reverse' then
    select * into m from public.crm_sale_commission_movements where id=(p_command->>'reverses_id')::uuid and commission_id=c.id;
    if not found or m.kind='reversal' then raise exception 'Movement not authorized' using errcode='42501'; end if;
    if m.kind='payment' and not public.can_manage_operations() then raise exception 'Controller required' using errcode='42501'; end if;
    if auth.uid()=c.partner_id and m.beneficiary_id<>auth.uid() then raise exception 'Own share only' using errcode='42501'; end if;
    beneficiary:=m.beneficiary_id;
    select coalesce(sum(cents),0) into reversed from public.crm_sale_commission_movements where reverses_id=m.id;
    if amount>m.cents-reversed then raise exception 'Reversal exceeds original' using errcode='22023'; end if;
    if c.revision>=500 and amount<>m.cents-reversed then
     raise exception 'Capacity reconciliation requires full remaining reversal' using errcode='22023'; end if;
    select * into i from public.crm_sale_commission_installments where id=m.installment_id;
   else
    if c.status<>'approved' or not exists(select 1 from public.sale_confirmations sc
     where sc.sale_id=s.id and sc.revision=s.revision and sc.status='confirmed') then
     raise exception 'Approved current sale required' using errcode='22023'; end if;
    select * into i from public.crm_sale_commission_installments
     where id=(p_command->>'installment_id')::uuid and commission_id=c.id and plan=c.plan;
    if not found then raise exception 'Installment not authorized' using errcode='42501'; end if;
    beneficiary:=coalesce((p_command->>'beneficiary_id')::uuid,c.owner_id);
    if auth.uid()=c.partner_id and beneficiary<>auth.uid() then raise exception 'Own share only' using errcode='42501'; end if;
   end if;
   select cents into share_cap from public.crm_sale_commission_shares where installment_id=i.id and beneficiary_id=beneficiary;
   if not found then raise exception 'Beneficiary not authorized' using errcode='42501'; end if;
   select coalesce(sum(case when x.kind='receipt' then x.cents when original.kind='receipt' then -x.cents else 0 end),0),
    coalesce(sum(case when x.kind='payment' then x.cents when original.kind='payment' then -x.cents else 0 end),0)
    into r,paid from public.crm_sale_commission_movements x
    left join public.crm_sale_commission_movements original on original.id=x.reverses_id where x.installment_id=i.id and x.beneficiary_id=beneficiary;
   if op='receipt' then r:=r+amount;
   elsif op='payment' then paid:=paid+amount;
   elsif m.kind='receipt' then r:=r-amount;
   else paid:=paid-amount; end if;
   if r<0 or r>share_cap or paid<0 or paid>r then
    raise exception 'Movement exceeds installment or received balance' using errcode='22023'; end if;
   insert into public.crm_sale_commission_movements(commission_id,installment_id,beneficiary_id,kind,cents,reverses_id,actor_id,reason)
    values(c.id,i.id,beneficiary,case when op='reverse' then 'reversal' else op end,amount,
     case when op='reverse' then m.id else null end,auth.uid(),reason) returning id into movement;
  end if;
  update public.crm_sale_commissions set revision=revision+1,status=c.status where id=c.id returning * into c;
 end if;
 result:=jsonb_build_object('id',c.id,'revision',c.revision,'movement_id',movement);
 insert into public.crm_sale_commission_history(commission_id,actor_id,request_id,revision,command,result,snapshot)
  values(c.id,auth.uid(),p_request_id,c.revision,p_command,result,to_jsonb(c));
 return result;
end $$;

-- Financial projection only. Never joins/exposes client, property, or sale PII.
create function public.crm_sale_commission_read(p_id uuid default null,p_before uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare output jsonb;
begin
 if auth.uid() is null or not public.can_manage_commercial() then raise exception 'Not authorized' using errcode='42501'; end if;
 if p_id is not null and not exists(select 1 from public.crm_sale_commissions c where c.id=p_id
  and (auth.uid() in(c.owner_id,c.partner_id) or public.can_manage_operations())) then
  raise exception 'Commission not authorized' using errcode='42501'; end if;
 select coalesce(jsonb_agg(row_data order by id desc),'[]'::jsonb) into output from (
  select c.id, jsonb_build_object('id',c.id,'sale_id',c.sale_id::text,'owner_id',c.owner_id,
   'beneficiary_id',c.beneficiary_id,'currency',c.currency,'total_cents',c.total_cents::text,
   'partner_id',c.partner_id,'partnership_id',c.partnership_id,'partnership_version',c.partnership_version,
   'partner_percentage',c.partner_percentage::text,
   'base_cents',c.base_cents::text,'revision',c.revision,'sale_revision',c.sale_revision,'plan',c.plan,'status',c.status,
   'installments',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'ordinal',i.ordinal,'due_date',i.due_date,
    'cents',i.cents::text,'shares',(select jsonb_agg(jsonb_build_object('beneficiary_id',a.beneficiary_id,'cents',a.cents::text) order by a.beneficiary_id)
     from public.crm_sale_commission_shares a where a.installment_id=i.id)) order by i.ordinal) from public.crm_sale_commission_installments i where i.commission_id=c.id and i.plan=c.plan),'[]'::jsonb),
   'movements',case when p_id is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object(
    'id',m.id,'installment_id',m.installment_id,'beneficiary_id',m.beneficiary_id,'kind',m.kind,'cents',m.cents::text,'reverses_id',m.reverses_id,
    'actor_id',m.actor_id,'reason',m.reason,'created_at',m.created_at) order by m.created_at,m.id)
    from public.crm_sale_commission_movements m where m.commission_id=c.id),'[]'::jsonb) end,
   'history',case when p_id is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object(
    'revision',h.revision,'actor_id',h.actor_id,'command',h.command,'snapshot',h.snapshot,'created_at',h.created_at)
    order by h.revision) from public.crm_sale_commission_history h where h.commission_id=c.id),'[]'::jsonb) end) as row_data
  from public.crm_sale_commissions c where (auth.uid() in(c.owner_id,c.partner_id) or public.can_manage_operations())
   and (p_id is null or c.id=p_id) and (p_before is null or c.id<p_before) order by c.id desc limit 101
 ) limited;
 return output;
end $$;
revoke all on function public.crm_sale_commission_command(uuid,jsonb),public.crm_sale_commission_read(uuid,uuid) from public,anon;
grant execute on function public.crm_sale_commission_command(uuid,jsonb),public.crm_sale_commission_read(uuid,uuid) to authenticated;
commit;
