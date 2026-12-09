-- PROPOSED ONLY. No remote execution. Historical fixture + migrations >=20261019
-- (all 25 migrations represented), then crm_closing_cases_v1.sql, then this file.
-- No dependency on milestones. No writes to clients/properties/financial entities.
-- RPC contract: read(client,before) returns latest revision + <=20 older snapshots;
-- save(client,property,expected revision,input,request UUID) appends, CAS/PT409.
-- Inputs: decimal BRL strings <=2 decimals (comma accepted), rate percent <=2 decimals;
-- months 1..600, monthly rate 0..5% or effective annual 0..100%, system SAC/PRICE.
-- Every output is recomputed here; no client schedule accepted. Numeric half-up
-- cents, monthly rate quantized 12dp. JS preview may differ <=1 cent per row due
-- to transcendental approximation; stored SQL output always wins (no tolerance on writes).
-- Formula sources and exclusions: lib/crm/housing-simulator.ts (housing-v1).
-- Sharing: explicit opt-in; two random UUIDs (244 random bits), SHA256 stored, <=168h,
-- revocable. No public route is installed; parent must coordinate token transport,
-- rate limiting, no analytics/referrer logging, no-store responses, and rendering.
begin;
create table public.crm_housing_versions (
 client_id bigint not null references public.clients(id), revision integer not null check(revision>0),
 owner_id uuid not null references auth.users(id), property_id bigint not null references public.properties(id),
 created_at timestamptz not null default now(), input jsonb not null, result jsonb not null,
 primary key(client_id,revision)
);
create table public.crm_housing_requests (
 owner_id uuid not null references auth.users(id), request_id uuid not null,
 payload jsonb not null, response jsonb not null, primary key(owner_id,request_id)
);
create table public.crm_housing_capabilities (
 token_hash bytea primary key, client_id bigint not null, revision integer not null,
 owner_id uuid not null references auth.users(id), expires_at timestamptz not null,
 revoked_at timestamptz, foreign key(client_id,revision) references public.crm_housing_versions(client_id,revision)
);
alter table public.crm_housing_versions enable row level security;
alter table public.crm_housing_requests enable row level security;
alter table public.crm_housing_capabilities enable row level security;
-- RPC-only access: no table grants or permissive policies, including history/tokens.
revoke all on public.crm_housing_versions,public.crm_housing_requests,public.crm_housing_capabilities from public,anon,authenticated;
create trigger housing_versions_immutable before update or delete on public.crm_housing_versions for each row execute function crm_private.closing_immutable();
create trigger housing_requests_immutable before update or delete on public.crm_housing_requests for each row execute function crm_private.closing_immutable();

create function crm_private.housing_client(p_client bigint) returns void
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.can_manage_commercial() or not exists(
  select 1 from public.clients where id=p_client and broker_id=auth.uid() and deleted_at is null
 ) then raise exception using errcode='42501',message='Cliente indisponivel'; end if;
end $$;
create function crm_private.housing_property(p_property bigint) returns void
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.can_manage_commercial() or not exists(
  select 1 from public.properties where id=p_property and deleted_at is null and (broker_id=auth.uid() or owner_id=auth.uid())
 ) then raise exception using errcode='42501',message='Imovel indisponivel'; end if;
end $$;
create function crm_private.housing_money(v jsonb) returns numeric
language plpgsql immutable set search_path='' as $$
declare s text:=replace(btrim(v#>>'{}'),',','.'); n numeric;
begin
 if jsonb_typeof(v) is distinct from 'string' or s !~ '^[0-9]{1,14}([.][0-9]{1,2})?$' then
  raise exception using errcode='22023',message='Valor decimal invalido'; end if;
 n:=s::numeric*100;
 if n>1000000000000 then raise exception using errcode='22023',message='Valor fora do limite'; end if;
 return n;
end $$;
create function crm_private.housing_calculate(x jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare price numeric; income numeric; principal numeric; own numeric; percent numeric; rate numeric;
 n integer; k integer; bal numeric; intr numeric; amort numeric; fixed numeric; total numeric:=0; peak numeric:=0;
 growth numeric:=1; denominator numeric:=1; units numeric;
 schedule jsonb:='[]';
begin
 if x is null or jsonb_typeof(x)<>'object' or
 (select count(*) from jsonb_object_keys(x))<>10 or
 exists(select 1 from jsonb_object_keys(x) as keys(key) where keys.key<>all(array['property_value','family_income','downpayment','fgts','subsidy','rate','rate_period','months','system','assumptions']))
 then raise exception using errcode='22023',message='Hipoteses invalidas'; end if;
 -- Explicit immutable assumption identifier, not arbitrary free-form claims.
 if x->>'assumptions' is distinct from 'housing-v1' or x->>'system' is null or x->>'system' not in ('SAC','PRICE')
 or x->>'rate_period' is null or x->>'rate_period' not in ('monthly','annual_effective')
 or jsonb_typeof(x->'months') is distinct from 'number' or (x->>'months') !~ '^[0-9]{1,3}$'
 then raise exception using errcode='22023',message='Sistema, taxa ou prazo invalido'; end if;
 n:=(x->>'months')::integer;
 if n<1 or n>600 then raise exception using errcode='22023',message='Prazo fora do limite'; end if;
 price:=crm_private.housing_money(x->'property_value'); income:=crm_private.housing_money(x->'family_income');
 own:=crm_private.housing_money(x->'downpayment')+crm_private.housing_money(x->'fgts')+crm_private.housing_money(x->'subsidy');
 if price<=0 or income<=0 or own>price then raise exception using errcode='22023',message='Recursos ou renda invalidos'; end if;
 principal:=price-own; bal:=principal;
 percent:=crm_private.housing_money(x->'rate')/100;
 if percent>(case when x->>'rate_period'='monthly' then 5 else 100 end) then raise exception using errcode='22023',message='Taxa fora do limite'; end if;
 rate:=round(case when x->>'rate_period'='monthly' then percent/100 else power(1+percent/100,1::numeric/12)-1 end,12);
 units:=rate*1000000000000;
 if rate=0 then fixed:=0;
 else
  -- Integer powers keep the annuity half-cent boundary independent of float PMT.
  for k in 1..n loop
   growth:=growth*(1000000000000+units); denominator:=denominator*1000000000000;
  end loop;
  fixed:=round(principal*units*growth/(1000000000000*(growth-denominator)));
 end if;
 for k in 1..n loop
  intr:=round(bal*rate);
  amort:=case when k=n then bal when x->>'system'='SAC' or rate=0 then round(principal*k/n)-round(principal*(k-1)/n) else greatest(0,fixed-intr) end;
  amort:=least(bal,amort); bal:=bal-amort; total:=total+intr; peak:=greatest(peak,amort+intr);
  schedule:=schedule||jsonb_build_array(jsonb_build_object('month',k,'payment',amort+intr,'interest',intr,'amortization',amort,'balance',bal));
 end loop;
 return jsonb_build_object('version','housing-v1','notice','Estimativa interna, nao e CET, recomendacao financeira ou aprovacao de credito. Exclui seguros, tarifas, tributos e indexadores. FGTS e subsidio informados, sem verificacao de elegibilidade.',
 'principal',principal,'monthly_rate',to_char(rate,'FM0.000000000000'),'total_interest',total,'total_paid',principal+total,'commitment_percent',peak/income*100,'schedule',schedule);
end $$;

create function public.crm_housing_read(p_client bigint,p_before integer default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v integer;
begin
 perform crm_private.housing_client(p_client);
 select coalesce(max(revision),0) into v from public.crm_housing_versions where client_id=p_client;
 return jsonb_build_object('revision',v,'history',coalesce((select jsonb_agg(to_jsonb(h) order by revision desc) from
  (select revision,created_at,property_id,input,result from public.crm_housing_versions
   where client_id=p_client and owner_id=auth.uid() and (p_before is null or revision<p_before)
   and exists(select 1 from public.properties p where p.id=property_id and p.deleted_at is null and (p.broker_id=auth.uid() or p.owner_id=auth.uid()))
   order by revision desc limit 20) h),'[]'::jsonb));
end $$;

create function public.crm_housing_save(p_client bigint,p_property bigint,p_revision integer,p_input jsonb,p_request uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v integer; payload jsonb; r public.crm_housing_requests; response jsonb; output jsonb;
begin
 perform crm_private.housing_client(p_client); perform crm_private.housing_property(p_property);
 -- Row locks serialize concurrent saves and prevent reference transfer during authorization.
 perform id from public.clients where id=p_client for update;
 perform id from public.properties where id=p_property for share;
 perform crm_private.housing_client(p_client); perform crm_private.housing_property(p_property);
 if p_request is null or p_revision is null then raise exception using errcode='22023',message='Requisicao obrigatoria'; end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||p_request::text,0));
 payload:=jsonb_build_object('client',p_client,'property',p_property,'revision',p_revision,'input',p_input);
 select * into r from public.crm_housing_requests where owner_id=auth.uid() and request_id=p_request;
 if found then
  if r.payload is distinct from payload then raise exception using errcode='PT409',message='Chave reutilizada'; end if;
  return r.response;
 end if;
 select coalesce(max(revision),0) into v from public.crm_housing_versions where client_id=p_client;
 if v<>p_revision then raise exception using errcode='PT409',message='Revisao desatualizada'; end if;
 output:=crm_private.housing_calculate(p_input);
 insert into public.crm_housing_versions(client_id,revision,owner_id,property_id,input,result)
 values(p_client,v+1,auth.uid(),p_property,p_input,output)
 returning jsonb_build_object('revision',revision,'created_at',created_at,'property_id',property_id,'input',input,'result',result) into response;
 insert into public.crm_housing_requests values(auth.uid(),p_request,payload,response);
 return response;
end $$;

create function public.crm_housing_share(p_client bigint,p_revision integer,p_opt_in boolean,p_hours integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare token text:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''); expiry timestamptz;
begin
 perform crm_private.housing_client(p_client);
 if not exists(select 1 from public.crm_housing_versions where client_id=p_client and revision=p_revision and owner_id=auth.uid()) then raise exception using errcode='42501',message='Simulacao indisponivel'; end if;
 if p_opt_in is distinct from true or p_hours is null or p_hours<1 or p_hours>168 then raise exception using errcode='22023',message='Consentimento e validade obrigatorios'; end if;
 expiry:=now()+make_interval(hours=>p_hours);
 insert into public.crm_housing_capabilities values(sha256(convert_to(token,'UTF8')),p_client,p_revision,auth.uid(),expiry,null);
 return jsonb_build_object('token',token,'expires_at',expiry);
end $$;
create function public.crm_housing_revoke(p_client bigint,p_revision integer) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 perform crm_private.housing_client(p_client);
 if not exists(select 1 from public.crm_housing_versions where client_id=p_client and revision=p_revision and owner_id=auth.uid()) then raise exception using errcode='42501',message='Simulacao indisponivel'; end if;
 update public.crm_housing_capabilities set revoked_at=now() where client_id=p_client and revision=p_revision and owner_id=auth.uid() and revoked_at is null;
 return true;
end $$;
create function public.crm_housing_public(p_token text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v public.crm_housing_versions;
begin
 if p_token is null or p_token !~ '^[a-f0-9]{64}$' then raise exception using errcode='42501',message='Apresentacao indisponivel'; end if;
 select h.* into v from public.crm_housing_versions h join public.crm_housing_capabilities c using(client_id,revision)
 join public.clients cl on cl.id=h.client_id
 where c.token_hash=sha256(convert_to(p_token,'UTF8')) and c.revoked_at is null and c.expires_at>now()
 and cl.deleted_at is null and cl.broker_id=h.owner_id and c.owner_id=h.owner_id
 and exists(select 1 from public.user_roles u join auth.users a on a.id=u.id where u.id=h.owner_id and u.disabled_at is null
 and u.role in ('broker','corretor','manager','admin') and (a.banned_until is null or a.banned_until<now())
 and (u.role in ('manager','admin') or exists(select 1 from public.brokers b where b.id=u.id and b.active)))
 and exists(select 1 from public.properties p where p.id=h.property_id and p.deleted_at is null and (p.owner_id=h.owner_id or p.broker_id=h.owner_id));
 if not found then raise exception using errcode='42501',message='Apresentacao indisponivel'; end if;
 -- Fixed allowlist: never serialize input, income, names, client/property IDs or commitment.
 return jsonb_build_object('version',v.result->'version','notice',v.result->'notice','principal',v.result->'principal',
 'monthly_rate',v.result->'monthly_rate','months',v.input->'months','system',v.input->'system',
 'first',v.result->'schedule'->0->'payment','last',v.result->'schedule'->-1->'payment','total_paid',v.result->'total_paid');
end $$;
revoke all on function crm_private.housing_client(bigint),crm_private.housing_property(bigint),crm_private.housing_money(jsonb),crm_private.housing_calculate(jsonb) from public,anon,authenticated;
revoke all on function public.crm_housing_read(bigint,integer),public.crm_housing_save(bigint,bigint,integer,jsonb,uuid),public.crm_housing_share(bigint,integer,boolean,integer),public.crm_housing_revoke(bigint,integer),public.crm_housing_public(text) from public,anon,authenticated;
grant execute on function public.crm_housing_read(bigint,integer),public.crm_housing_save(bigint,bigint,integer,jsonb,uuid),public.crm_housing_share(bigint,integer,boolean,integer),public.crm_housing_revoke(bigint,integer) to authenticated;
grant execute on function public.crm_housing_public(text) to anon,authenticated;
commit;
