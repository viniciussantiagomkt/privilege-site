-- PROPOSED ONLY. Apply after the existing CRM foundation and portfolio hardening.
-- Coordinated release required: replace ALL legacy proposal/negotiation writers.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.proposals
  add column workflow_revision bigint not null default 0 check (workflow_revision >= 0),
  add column workflow_terms text not null default '',
  add column workflow_archived_at timestamptz;
alter table public.negotiations
  add column workflow_revision bigint not null default 0 check (workflow_revision >= 0),
  add column workflow_archived_at timestamptz;
alter table public.crm_automation_preferences
  add column proposal_followup boolean not null default false,
  add column proposal_followup_days integer not null default 2 check (proposal_followup_days between 1 and 30);

create table public.crm_proposal_workflow_events (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users(id),
  proposal_id bigint not null references public.proposals(id),
  negotiation_id bigint references public.negotiations(id),
  revision bigint not null,
  operation text not null check (operation in ('INSERT','UPDATE')),
  before_data jsonb,
  after_data jsonb not null,
  created_at timestamptz not null default now()
);
create unique index crm_proposal_workflow_proposal_revision on public.crm_proposal_workflow_events(proposal_id,revision) where negotiation_id is null;
create unique index crm_proposal_workflow_negotiation_revision on public.crm_proposal_workflow_events(negotiation_id,revision) where negotiation_id is not null;
create index crm_proposal_workflow_owner_history on public.crm_proposal_workflow_events(owner_id,id);
create table public.crm_proposal_workflow_receipts (
  owner_id uuid not null references auth.users(id),
  request_id uuid not null,
  request_body jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key(owner_id,request_id)
);
alter table public.tasks
  add column proposal_id bigint references public.proposals(id),
  add column proposal_workflow_event_id bigint unique references public.crm_proposal_workflow_events(id);
alter table public.notifications
  add column proposal_workflow_event_id bigint unique references public.crm_proposal_workflow_events(id);
create index crm_proposal_workflow_tasks on public.tasks(proposal_id,broker_id) where proposal_id is not null;
alter table public.crm_proposal_workflow_events enable row level security;
alter table public.crm_proposal_workflow_receipts enable row level security;
create policy proposal_workflow_history_owner on public.crm_proposal_workflow_events for select to authenticated using (owner_id=auth.uid() and public.can_manage_commercial());
create policy proposal_workflow_receipt_owner on public.crm_proposal_workflow_receipts for select to authenticated using (owner_id=auth.uid() and public.can_manage_commercial());
revoke all on public.crm_proposal_workflow_events, public.crm_proposal_workflow_receipts from public, anon, authenticated;
grant select on public.crm_proposal_workflow_events to authenticated;
-- No direct writer can opt out of CAS, forge revisions, or hard-delete history.
revoke insert,update,delete,truncate on public.proposals,public.negotiations from public,anon,authenticated;

create function crm_private.proposal_workflow_actor() returns uuid
language plpgsql stable security definer set search_path='' as $$
declare actor uuid := auth.uid();
begin
  if actor is null or not exists (
    select 1 from public.user_roles r join auth.users u on u.id=r.id
    where r.id=actor and r.disabled_at is null and r.role in ('admin','manager','broker','corretor')
      and (u.banned_until is null or u.banned_until<=now())
      and (r.role not in ('broker','corretor') or exists(select 1 from public.brokers b where b.id=actor and b.active))
  ) then raise exception using errcode='42501',message='Acesso negado.'; end if;
  return actor;
end $$;

create function crm_private.proposal_workflow_refs(p_owner uuid,p_client bigint,p_property bigint) returns void
language plpgsql security definer set search_path='' as $$
begin
  if p_owner is distinct from crm_private.proposal_workflow_actor()
    or not exists(select 1 from public.clients c where c.id=p_client and c.broker_id=p_owner and c.deleted_at is null)
    or not exists(select 1 from public.properties p where p.id=p_property and p.deleted_at is null and (p.owner_id=p_owner or p.broker_id=p_owner))
  then raise exception using errcode='42501',message='Cliente, imovel ou responsavel fora da carteira.'; end if;
end $$;

create function crm_private.proposal_workflow_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
declare p public.proposals;
begin
  -- Compare execution identity, never a caller-settable custom GUC.
  if current_user <> pg_catalog.pg_get_userbyid((select proowner from pg_catalog.pg_proc where oid='public.crm_save_proposal(bigint,bigint,uuid,jsonb)'::regprocedure)) then
    raise exception using errcode='42501',message='Use os RPCs do workflow.';
  end if;
  if tg_op='DELETE' then raise exception using errcode='42501',message='Arquive sem apagar o historico.'; end if;
  if tg_op='UPDATE' then
    if new.workflow_revision is distinct from old.workflow_revision then
      raise exception using errcode='42501',message='Revisao controlada pelo banco.';
    end if;
    new.workflow_revision := old.workflow_revision+1;
  else
    if new.workflow_revision<>0 then raise exception using errcode='42501',message='Revisao inicial invalida.'; end if;
    new.workflow_revision := 1;
  end if;
  new.updated_at := now();
  if tg_table_name='proposals' then
    if tg_op='UPDATE' and new.broker_id is distinct from old.broker_id then raise exception using errcode='42501',message='Responsavel imutavel.'; end if;
    perform crm_private.proposal_workflow_refs(new.broker_id,new.client_id,new.property_id);
    if new.value is null or new.value::text in ('NaN','Infinity','-Infinity') or new.value<=0 or new.value>999999999999.99 or length(new.workflow_terms)>10000 then
      raise exception using errcode='22023',message='Valor ou condicoes invalidos.';
    end if;
  else
    if tg_op='UPDATE' and new.proposal_id is distinct from old.proposal_id then raise exception using errcode='42501',message='Proposta da negociacao imutavel.'; end if;
    select * into p from public.proposals where id=new.proposal_id for update;
    if not found or p.workflow_archived_at is not null then raise exception using errcode='42501',message='Proposta indisponivel.'; end if;
    perform crm_private.proposal_workflow_refs(p.broker_id,p.client_id,p.property_id);
    if length(coalesce(new.notes,''))>10000 then raise exception using errcode='22023',message='Condicoes muito longas.'; end if;
    if new.workflow_archived_at is null and new.status in ('aberta','em_andamento') and exists(
      select 1 from public.negotiations n where n.proposal_id=new.proposal_id and n.id<>new.id and n.workflow_archived_at is null and n.status in ('aberta','em_andamento')
    ) then raise exception using errcode='PT409',message='Ja existe negociacao ativa.'; end if;
  end if;
  return new;
end $$;

create function crm_private.proposal_workflow_record() returns trigger
language plpgsql security definer set search_path='' as $$
declare p public.proposals; eid bigint; days integer;
begin
  if tg_table_name='proposals' then p:=new; else select * into p from public.proposals where id=new.proposal_id; end if;
  insert into public.crm_proposal_workflow_events(owner_id,proposal_id,negotiation_id,revision,operation,before_data,after_data)
  values(p.broker_id,p.id,case when tg_table_name='negotiations' then new.id end,new.workflow_revision,tg_op,
    case when tg_op='UPDATE' then to_jsonb(old) end,to_jsonb(new)) returning id into eid;
  if tg_table_name='proposals' then
    if new.status='enviada' and new.workflow_archived_at is null and (tg_op='INSERT' or old.status is distinct from new.status) then
      select proposal_followup_days into days from public.crm_automation_preferences where owner_id=p.broker_id and proposal_followup;
      if found then
        insert into public.tasks(title,description,broker_id,client_id,property_id,proposal_id,proposal_workflow_event_id,due_at)
        values('Retornar sobre proposta #'||p.id,'Acompanhar proposta enviada.',p.broker_id,p.client_id,p.property_id,p.id,eid,now()+pg_catalog.make_interval(days=>days));
        insert into public.notifications(user_id,title,description,type,entity_type,entity_id,target_path,proposal_workflow_event_id)
        values(p.broker_id,'Retorno de proposta agendado','Proposta #'||p.id||' - revisao '||new.workflow_revision,'task','proposal',p.id,'/admin/negocios?proposal='||p.id,eid);
      end if;
    end if;
  end if;
  return new;
end $$;
create function crm_private.proposal_workflow_append_only() returns trigger
language plpgsql set search_path='' as $$ begin raise exception using errcode='42501',message='Registro imutavel.'; end $$;
create trigger proposal_workflow_events_immutable before update or delete on public.crm_proposal_workflow_events for each row execute function crm_private.proposal_workflow_append_only();
create trigger proposal_workflow_receipts_immutable before update or delete on public.crm_proposal_workflow_receipts for each row execute function crm_private.proposal_workflow_append_only();

-- One serialized command path for receipts, authorization and revision checks.
create function crm_private.proposal_workflow_command(p_kind text,p_id bigint,p_expected_revision bigint,p_request_id uuid,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=crm_private.proposal_workflow_actor(); body jsonb; receipt public.crm_proposal_workflow_receipts;
  p public.proposals; n public.negotiations; result jsonb; amount numeric; target bigint; pref public.crm_automation_preferences;
begin
  if p_request_id is null or p_kind is null or p_kind not in ('proposal','negotiation','preference') or p_payload is null or jsonb_typeof(p_payload)<>'object' then
    raise exception using errcode='22023',message='Comando invalido.';
  end if;
  -- Serializes same-owner requests, including creates and preference changes.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text,9909));
  body:=jsonb_build_object('kind',p_kind,'id',p_id,'revision',p_expected_revision,'payload',p_payload);
  select * into receipt from public.crm_proposal_workflow_receipts where owner_id=actor and request_id=p_request_id;
  if found then
    if receipt.request_body is distinct from body then raise exception using errcode='PT409',message='Requisicao reutilizada com outro conteudo.'; end if;
    -- A receipt is immutable evidence, not a permanent authorization grant.
    if p_kind in ('proposal','negotiation') then
      if p_kind='negotiation' then
        select * into n from public.negotiations where id=(receipt.result->>'id')::bigint for share;
        if not found then raise exception using errcode='42501',message='Negociacao indisponivel.'; end if;
        target:=n.proposal_id;
      else target:=(receipt.result->>'id')::bigint; end if;
      select * into p from public.proposals where id=target for share;
      if not found or p.broker_id is distinct from actor
        or (p_kind='negotiation' and p.workflow_archived_at is not null)
      then raise exception using errcode='42501',message='Proposta indisponivel.'; end if;
      perform 1 from public.clients where id in (p.client_id,(receipt.result->>'client_id')::bigint) for share;
      perform 1 from public.properties where id in (p.property_id,(receipt.result->>'property_id')::bigint) for share;
      perform crm_private.proposal_workflow_refs(p.broker_id,p.client_id,p.property_id);
      if p_kind='proposal' then
        perform crm_private.proposal_workflow_refs(actor,(receipt.result->>'client_id')::bigint,(receipt.result->>'property_id')::bigint);
      end if;
    end if;
    return receipt.result;
  end if;
  if p_kind='preference' then
    if p_payload - array['enabled','days'] <> '{}'::jsonb or jsonb_typeof(p_payload->'enabled') is distinct from 'boolean'
      or coalesce(p_payload->>'days','') !~ '^[0-9]{1,2}$' or (p_payload->>'days')::integer not between 1 and 30 then
      raise exception using errcode='22023',message='Preferencia invalida.';
    end if;
    insert into public.crm_automation_preferences(owner_id,proposal_followup,proposal_followup_days)
    values(actor,(p_payload->>'enabled')::boolean,(p_payload->>'days')::integer)
    on conflict(owner_id) do update set proposal_followup=excluded.proposal_followup,proposal_followup_days=excluded.proposal_followup_days,updated_at=now()
    returning * into pref;
    result:=jsonb_build_object('enabled',pref.proposal_followup,'days',pref.proposal_followup_days);
  else
    if p_expected_revision is null or p_expected_revision<0 or (p_id is null and p_expected_revision<>0) then raise exception using errcode='PT409',message='Revisao esperada obrigatoria.'; end if;
    if p_kind='proposal' then
      if p_payload - array['client_id','property_id','broker_id','value','status','workflow_terms','archived'] <> '{}'::jsonb then raise exception using errcode='22023',message='Campos desconhecidos.'; end if;
      if p_id is not null then
        select * into p from public.proposals where id=p_id for update;
        if not found or p.broker_id is distinct from actor then raise exception using errcode='42501',message='Proposta indisponivel.'; end if;
        if p.workflow_revision<>p_expected_revision then raise exception using errcode='PT409',message='Proposta alterada. Recarregue.'; end if;
      else p.broker_id:=actor; p.status:='rascunho'; p.workflow_terms:=''; end if;
      if p_payload ? 'broker_id' and (p_payload->>'broker_id')::uuid is distinct from actor then raise exception using errcode='42501',message='Responsavel invalido.'; end if;
      if p_payload ? 'client_id' then p.client_id:=(p_payload->>'client_id')::bigint; end if;
      if p_payload ? 'property_id' then p.property_id:=(p_payload->>'property_id')::bigint; end if;
      perform crm_private.proposal_workflow_refs(p.broker_id,p.client_id,p.property_id);
      if p_payload ? 'value' then
        if coalesce(p_payload->>'value','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$' then raise exception using errcode='22023',message='Valor deve ter ate duas casas decimais.'; end if;
        amount:=(p_payload->>'value')::numeric; p.value:=amount;
      end if;
      if p_payload ? 'status' then p.status:=(p_payload->>'status')::public.proposal_status; end if;
      if p.status is null then raise exception using errcode='22023',message='Situacao obrigatoria.'; end if;
      if p_payload ? 'workflow_terms' then p.workflow_terms:=coalesce(p_payload->>'workflow_terms',''); end if;
      if p_payload ? 'archived' then
        if jsonb_typeof(p_payload->'archived') is distinct from 'boolean' then raise exception using errcode='22023',message='Arquivo invalido.'; end if;
        p.workflow_archived_at:=case when (p_payload->>'archived')::boolean then now() end;
      end if;
      if p_id is null then
        insert into public.proposals(client_id,property_id,broker_id,value,status,workflow_terms,workflow_archived_at)
        values(p.client_id,p.property_id,actor,p.value,p.status,p.workflow_terms,p.workflow_archived_at) returning * into p;
      else
        update public.proposals set client_id=p.client_id,property_id=p.property_id,value=p.value,status=p.status,workflow_terms=p.workflow_terms,workflow_archived_at=p.workflow_archived_at where id=p_id returning * into p;
      end if;
      result:=to_jsonb(p);
    else
      if p_payload - array['proposal_id','notes','status','archived'] <> '{}'::jsonb then raise exception using errcode='22023',message='Campos desconhecidos.'; end if;
      if p_id is not null then
        select * into n from public.negotiations where id=p_id for update;
        if not found then raise exception using errcode='42501',message='Negociacao indisponivel.'; end if;
        target:=n.proposal_id;
      else target:=(p_payload->>'proposal_id')::bigint; n.status:='aberta'; end if;
      select * into p from public.proposals where id=target for update;
      if not found or p.broker_id is distinct from actor or p.workflow_archived_at is not null then raise exception using errcode='42501',message='Proposta indisponivel.'; end if;
      perform crm_private.proposal_workflow_refs(p.broker_id,p.client_id,p.property_id);
      if p_id is not null and n.workflow_revision<>p_expected_revision then raise exception using errcode='PT409',message='Negociacao alterada. Recarregue.'; end if;
      if p_payload ? 'proposal_id' and (p_payload->>'proposal_id')::bigint is distinct from target then raise exception using errcode='42501',message='Proposta imutavel.'; end if;
      if p_payload ? 'notes' then n.notes:=p_payload->>'notes'; end if;
      if p_payload ? 'status' then n.status:=(p_payload->>'status')::public.negotiation_status; end if;
      if n.status is null then raise exception using errcode='22023',message='Situacao obrigatoria.'; end if;
      if p_payload ? 'archived' then
        if jsonb_typeof(p_payload->'archived') is distinct from 'boolean' then raise exception using errcode='22023',message='Arquivo invalido.'; end if;
        n.workflow_archived_at:=case when (p_payload->>'archived')::boolean then now() end;
      end if;
      if p_id is null then
        insert into public.negotiations(proposal_id,status,notes,workflow_archived_at) values(target,n.status,n.notes,n.workflow_archived_at) returning * into n;
      else update public.negotiations set status=n.status,notes=n.notes,workflow_archived_at=n.workflow_archived_at where id=p_id returning * into n; end if;
      result:=to_jsonb(n);
    end if;
  end if;
  insert into public.crm_proposal_workflow_receipts(owner_id,request_id,request_body,result) values(actor,p_request_id,body,result);
  return result;
end $$;

create function public.crm_save_proposal(p_id bigint,p_expected_revision bigint,p_request_id uuid,p_payload jsonb) returns jsonb
language sql security definer set search_path='' as $$ select crm_private.proposal_workflow_command('proposal',$1,$2,$3,$4) $$;
create function public.crm_save_negotiation(p_id bigint,p_expected_revision bigint,p_request_id uuid,p_payload jsonb) returns jsonb
language sql security definer set search_path='' as $$ select crm_private.proposal_workflow_command('negotiation',$1,$2,$3,$4) $$;
create function public.crm_proposal_workflow_status(p_kind text,p_id bigint,p_expected_revision bigint,p_request_id uuid,p_status text) returns jsonb
language plpgsql security definer set search_path='' as $$ begin
  if p_kind is null or p_kind not in ('proposal','negotiation') or p_id is null then raise exception using errcode='22023',message='Destino invalido.'; end if;
  return crm_private.proposal_workflow_command(p_kind,p_id,p_expected_revision,p_request_id,jsonb_build_object('status',p_status));
end $$;
create function public.crm_proposal_followup_preference(p_enabled boolean,p_days integer,p_request_id uuid) returns jsonb
language sql security definer set search_path='' as $$ select crm_private.proposal_workflow_command('preference',null,null,$3,jsonb_build_object('enabled',$1,'days',$2)) $$;
create function public.crm_proposal_workflow_load(p_proposal_id bigint default null,p_negotiation_id bigint default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=crm_private.proposal_workflow_actor(); result jsonb; target bigint:=p_proposal_id;
begin
  if p_negotiation_id is not null then
    select n.proposal_id into target from public.negotiations n join public.proposals p on p.id=n.proposal_id where n.id=p_negotiation_id and p.broker_id=actor;
    if not found or (p_proposal_id is not null and target<>p_proposal_id) then raise exception using errcode='42501',message='Registro indisponivel.'; end if;
  end if;
  if target is not null and not exists(select 1 from public.proposals p where p.id=target and p.broker_id=actor) then raise exception using errcode='42501',message='Registro indisponivel.'; end if;
  with own_proposals as materialized (select p.* from public.proposals p where p.broker_id=actor),
  chosen_proposals as materialized (select p.* from own_proposals p order by (p.id=target) desc nulls last,p.id desc limit 200),
  own_negotiations as materialized (select n.* from public.negotiations n join own_proposals p on p.id=n.proposal_id),
  chosen_negotiations as materialized (select n.* from own_negotiations n where n.proposal_id in(select id from chosen_proposals) order by (n.id=p_negotiation_id) desc nulls last,n.id desc limit 400),
  own_clients as materialized (select c.id,c.name from public.clients c where c.broker_id=actor and c.deleted_at is null),
  chosen_clients as materialized (select c.* from own_clients c order by (c.id in(select client_id from chosen_proposals)) desc,c.id desc limit 200),
  own_properties as materialized (select p.id,p.title,p.property_code from public.properties p where p.deleted_at is null and (p.owner_id=actor or p.broker_id=actor)),
  chosen_properties as materialized (select p.* from own_properties p order by (p.id in(select property_id from chosen_proposals)) desc nulls last,p.id desc limit 200),
  chosen_events as materialized (select e.* from public.crm_proposal_workflow_events e where e.owner_id=actor and e.proposal_id in(select id from chosen_proposals) order by (e.proposal_id=target) desc nulls last,e.id desc limit 200),
  chosen_tasks as materialized (select t.* from public.tasks t where t.broker_id=actor and t.proposal_id in(select id from chosen_proposals) and t.deleted_at is null order by (t.proposal_id=target) desc nulls last,t.due_at,t.id limit 200),
  counts as (select 'proposals' name,(select count(*) from chosen_proposals) loaded,(select count(*) from own_proposals) total
    union all select 'negotiations',(select count(*) from chosen_negotiations),(select count(*) from own_negotiations)
    union all select 'clients',(select count(*) from chosen_clients),(select count(*) from own_clients)
    union all select 'properties',(select count(*) from chosen_properties),(select count(*) from own_properties)
    union all select 'events',(select count(*) from chosen_events),(select count(*) from public.crm_proposal_workflow_events where owner_id=actor)
    union all select 'tasks',(select count(*) from chosen_tasks),(select count(*) from public.tasks where broker_id=actor and proposal_id is not null and deleted_at is null))
  select jsonb_build_object('owner_id',actor,
    'proposals',coalesce((select jsonb_agg(to_jsonb(p) order by p.id desc) from chosen_proposals p),'[]'::jsonb),
    'negotiations',coalesce((select jsonb_agg(to_jsonb(n) order by n.id desc) from chosen_negotiations n),'[]'::jsonb),
    'clients',coalesce((select jsonb_agg(to_jsonb(c) order by c.name,c.id) from chosen_clients c),'[]'::jsonb),
    'properties',coalesce((select jsonb_agg(to_jsonb(p) order by p.id desc) from chosen_properties p),'[]'::jsonb),
    'events',coalesce((select jsonb_agg(to_jsonb(e) order by e.id desc) from chosen_events e),'[]'::jsonb),
    'tasks',coalesce((select jsonb_agg(to_jsonb(t) order by t.due_at,t.id) from chosen_tasks t),'[]'::jsonb),
    'coverage',(select jsonb_object_agg(name,jsonb_build_object('loaded',loaded,'total',total,'truncated',loaded<total)) from counts),
    'preference',coalesce((select jsonb_build_object('enabled',proposal_followup,'days',proposal_followup_days) from public.crm_automation_preferences where owner_id=actor),'{"enabled":false,"days":2}'::jsonb)
  ) into result;
  return result;
end $$;

create trigger proposal_workflow_guard before insert or update or delete on public.proposals for each row execute function crm_private.proposal_workflow_guard();
create trigger negotiation_workflow_guard before insert or update or delete on public.negotiations for each row execute function crm_private.proposal_workflow_guard();
create trigger proposal_workflow_history after insert or update on public.proposals for each row execute function crm_private.proposal_workflow_record();
create trigger negotiation_workflow_history after insert or update on public.negotiations for each row execute function crm_private.proposal_workflow_record();

create function crm_private.proposal_workflow_task_link() returns trigger
language plpgsql security invoker set search_path='' as $$
declare p public.proposals; snapshot jsonb;
begin
  if new.proposal_id is null and new.proposal_workflow_event_id is null then
    if tg_op='UPDATE' and (old.proposal_id is not null or old.proposal_workflow_event_id is not null) then
      raise exception using errcode='42501',message='Vinculo de retorno permanente.';
    end if;
    return new;
  end if;
  if tg_op='UPDATE' and (new.proposal_id is distinct from old.proposal_id or new.proposal_workflow_event_id is distinct from old.proposal_workflow_event_id) then
    raise exception using errcode='42501',message='Vinculo de retorno permanente.';
  end if;
  if tg_op='INSERT' and new.proposal_workflow_event_id is not null
    and current_user <> pg_catalog.pg_get_userbyid((select proowner from pg_catalog.pg_proc where oid='public.crm_save_proposal(bigint,bigint,uuid,jsonb)'::regprocedure)) then
    raise exception using errcode='42501',message='Evento automatico reservado ao workflow.';
  end if;
  select * into p from public.proposals where id=new.proposal_id;
  if not found or p.broker_id is distinct from auth.uid() or new.broker_id is distinct from p.broker_id
  then raise exception using errcode='42501',message='Vinculo de retorno fora da carteira.'; end if;
  if new.proposal_workflow_event_id is not null then
    select e.after_data into snapshot from public.crm_proposal_workflow_events e where e.id=new.proposal_workflow_event_id and e.proposal_id=p.id and e.owner_id=p.broker_id and e.negotiation_id is null;
    if not found then raise exception using errcode='42501',message='Evento de retorno invalido.'; end if;
  else snapshot:=to_jsonb(p); end if;
  if new.client_id is distinct from (snapshot->>'client_id')::bigint or new.property_id is distinct from (snapshot->>'property_id')::bigint then
    raise exception using errcode='42501',message='Referencias do retorno invalidas.';
  end if;
  return new;
end $$;
create trigger proposal_workflow_task_link before insert or update on public.tasks for each row execute function crm_private.proposal_workflow_task_link();

revoke all on function crm_private.proposal_workflow_actor(),crm_private.proposal_workflow_refs(uuid,bigint,bigint),crm_private.proposal_workflow_guard(),crm_private.proposal_workflow_record(),crm_private.proposal_workflow_append_only(),crm_private.proposal_workflow_command(text,bigint,bigint,uuid,jsonb),crm_private.proposal_workflow_task_link() from public,anon,authenticated;
revoke all on function public.crm_save_proposal(bigint,bigint,uuid,jsonb),public.crm_save_negotiation(bigint,bigint,uuid,jsonb),public.crm_proposal_workflow_status(text,bigint,bigint,uuid,text),public.crm_proposal_followup_preference(boolean,integer,uuid),public.crm_proposal_workflow_load(bigint,bigint) from public,anon,authenticated;
grant execute on function public.crm_save_proposal(bigint,bigint,uuid,jsonb),public.crm_save_negotiation(bigint,bigint,uuid,jsonb),public.crm_proposal_workflow_status(text,bigint,bigint,uuid,text),public.crm_proposal_followup_preference(boolean,integer,uuid),public.crm_proposal_workflow_load(bigint,bigint) to authenticated;
commit;
