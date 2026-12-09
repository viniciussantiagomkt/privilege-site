-- PROPOSED ONLY. Load after crm_closing_cases_v1.sql; never implies bank approval.
begin;
create table public.crm_closing_milestones (
 case_id uuid not null references public.crm_closing_cases(id),
 stage text not null check(stage in ('simulacao','analise_credito','itbi','cartorio','registro_contrato','entrega')),
 position integer not null,
 status text not null default 'pendente' check(status in ('pendente','em_andamento','bloqueado','concluido')),
 responsible_id uuid not null references auth.users(id),
 external_role text not null default 'nenhum' check(external_role in ('nenhum','banco','cartorio','prefeitura','cliente')),
 due_at timestamptz not null check(isfinite(due_at)),
 reference text not null default '' check(length(reference)<=120 and reference !~ '[[:cntrl:]]'),
 decision text not null default 'nao_informada' check(decision in ('nao_informada','em_analise','aprovada_externamente','negada_externamente')),
 revision integer not null default 1 check(revision>0),
 primary key(case_id,stage), unique(case_id,position),
 check(stage='analise_credito' or decision='nao_informada')
);
create table public.crm_closing_milestone_history (
 case_id uuid not null references public.crm_closing_cases(id), revision integer not null,
 actor_id uuid not null references auth.users(id), happened_at timestamptz not null default now(),
 snapshot jsonb not null, primary key(case_id,revision)
);
create table public.crm_closing_milestone_requests (
 actor_id uuid not null references auth.users(id), request_id uuid not null,
 payload jsonb not null, result jsonb not null, primary key(actor_id,request_id)
);
alter table public.crm_closing_milestones enable row level security;
alter table public.crm_closing_milestone_history enable row level security;
alter table public.crm_closing_milestone_requests enable row level security;
create policy milestone_owner on public.crm_closing_milestones for select to authenticated
 using(exists(select 1 from public.crm_closing_cases c where c.id=case_id and crm_private.closing_allowed(c)));
create policy milestone_history_owner on public.crm_closing_milestone_history for select to authenticated
 using(exists(select 1 from public.crm_closing_cases c where c.id=case_id and crm_private.closing_allowed(c)));
revoke all on public.crm_closing_milestones,public.crm_closing_milestone_history,public.crm_closing_milestone_requests from public,anon,authenticated;
grant select on public.crm_closing_milestones,public.crm_closing_milestone_history to authenticated;
create trigger milestone_history_immutable before update or delete on public.crm_closing_milestone_history for each row execute function crm_private.closing_immutable();
create trigger milestone_requests_immutable before update or delete on public.crm_closing_milestone_requests for each row execute function crm_private.closing_immutable();

create function crm_private.closing_milestones_completion_guard() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.phase='concluido' and (
  not exists(select 1 from public.crm_closing_milestone_history h where h.case_id=new.id)
  or exists(
   select 1 from unnest(case when new.kind='financiamento'
    then array['simulacao','analise_credito','itbi','cartorio','registro_contrato','entrega']
    else array['itbi','cartorio','registro_contrato','entrega'] end) expected(stage)
   where not exists(select 1 from public.crm_closing_milestones m
    where m.case_id=new.id and m.stage=expected.stage and m.status='concluido')
  )
  or exists(select 1 from public.crm_closing_milestones m where m.case_id=new.id and m.status<>'concluido')
 ) then
  raise exception using errcode='22023',message='Conclua todos os marcos antes de encerrar o caso';
 end if;
 return new;
end $$;
revoke all on function crm_private.closing_milestones_completion_guard() from public,anon,authenticated;
create trigger closing_milestones_completion_guard before insert or update on public.crm_closing_cases
 for each row execute function crm_private.closing_milestones_completion_guard();

create function public.crm_closing_milestones_read(p_case uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare c public.crm_closing_cases;
begin
 select * into c from public.crm_closing_cases where id=p_case;
 if not found or not crm_private.closing_allowed(c) then raise exception using errcode='42501',message='Caso indisponivel'; end if;
 return jsonb_build_object('case',to_jsonb(c),'revision',coalesce((select max(revision) from public.crm_closing_milestone_history where case_id=c.id),0),
 'milestones',coalesce((select jsonb_agg(to_jsonb(m) order by position) from public.crm_closing_milestones m where case_id=c.id),'[]'::jsonb),
 'history',coalesce((select jsonb_agg(to_jsonb(h) order by revision) from public.crm_closing_milestone_history h where case_id=c.id),'[]'::jsonb));
end $$;

create function public.crm_closing_milestones_command(p_request uuid,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare c public.crm_closing_cases; m public.crm_closing_milestones; r public.crm_closing_milestone_requests;
 u uuid:=auth.uid(); v integer; result jsonb; stages text[]; s text; n integer:=0;
begin
 if u is null or not public.can_manage_commercial() then raise exception using errcode='42501',message='Sessao indisponivel'; end if;
 if p_request is null or p_payload is null or jsonb_typeof(p_payload)<>'object' then raise exception using errcode='22023',message='Comando invalido'; end if;
 if exists(select 1 from unnest(array['action','case_id','revision']) k where p_payload->>k is null) then
  raise exception using errcode='22023',message='Campos obrigatorios ausentes ou nulos'; end if;
 perform pg_advisory_xact_lock(hashtextextended(u::text||p_request::text,0));
 select * into r from public.crm_closing_milestone_requests where actor_id=u and request_id=p_request;
 -- Authorize before replay or validation, including valid foreign payloads.
 select * into c from public.crm_closing_cases where id=(p_payload->>'case_id')::uuid for update;
 if not found or not crm_private.closing_allowed(c) then raise exception using errcode='42501',message='Caso indisponivel'; end if;
 perform p.id from public.proposals p join public.clients cl on cl.id=p.client_id join public.properties pr on pr.id=p.property_id
 where p.id=c.proposal_id for share of p,cl,pr;
 if not crm_private.closing_allowed(c) then raise exception using errcode='42501',message='Vinculos indisponiveis'; end if;
 if r.request_id is not null then
  if r.payload<>p_payload then raise exception using errcode='PT409',message='Chave reutilizada com outro comando'; end if;
  return r.result;
 end if;
 if exists(select 1 from jsonb_object_keys(p_payload) k where not k=any(array['action','case_id','revision','stage','status','due_at','external_role','reference','decision']))
 or p_payload->>'action' is null or p_payload->>'action' not in ('initialize','update') then raise exception using errcode='22023',message='Metadados invalidos'; end if;
 select coalesce(max(revision),0) into v from public.crm_closing_milestone_history where case_id=c.id;
 if v is distinct from (p_payload->>'revision')::integer then raise exception using errcode='PT409',message='Revisao desatualizada; atualize o caso'; end if;
 if c.phase in ('concluido','cancelado') then raise exception using errcode='22023',message='Caso encerrado'; end if;
 if p_payload->>'action'='initialize' then
  if v<>0 then raise exception using errcode='PT409',message='Marcos ja inicializados'; end if;
  if p_payload - array['action','case_id','revision'] <> '{}'::jsonb then raise exception using errcode='22023',message='Inicializacao sem campos adicionais'; end if;
  stages:=case when c.kind='financiamento' then array['simulacao','analise_credito','itbi','cartorio','registro_contrato','entrega'] else array['itbi','cartorio','registro_contrato','entrega'] end;
  foreach s in array stages loop
   n:=n+1;
   insert into public.crm_closing_milestones(case_id,stage,position,responsible_id,due_at) values(c.id,s,n,u,c.due_at);
  end loop;
 else
  select * into m from public.crm_closing_milestones where case_id=c.id and stage=p_payload->>'stage';
  if not found then raise exception using errcode='22023',message='Marco indisponivel'; end if;
  if exists(select 1 from unnest(array['status','due_at','external_role','reference','decision']) k where p_payload->>k is null) then
   raise exception using errcode='22023',message='Campos obrigatorios ausentes ou nulos'; end if;
  if p_payload->>'decision'='aprovada_externamente' and (c.phase='pendencia' or p_payload->>'status'<>'concluido') then
   raise exception using errcode='22023',message='Caso bloqueado ou analise nao concluida'; end if;
  if p_payload->>'status'='concluido' then
   if c.phase='pendencia' or exists(select 1 from public.crm_closing_milestones where case_id=c.id and position<m.position and status<>'concluido') then
    raise exception using errcode='22023',message='Resolva o bloqueio e conclua os marcos anteriores'; end if;
   if m.stage='analise_credito' and (p_payload->>'decision'<>'aprovada_externamente' or btrim(p_payload->>'reference')='') then
    raise exception using errcode='22023',message='Decisao externa e referencia obrigatorias'; end if;
  elsif exists(select 1 from public.crm_closing_milestones where case_id=c.id and position>m.position and status='concluido') then
   raise exception using errcode='22023',message='Reabra primeiro os marcos posteriores';
  end if;
  if p_payload->>'decision' in ('aprovada_externamente','negada_externamente') and (m.stage<>'analise_credito' or btrim(p_payload->>'reference')='') then
   raise exception using errcode='22023',message='Referencia de decisao externa obrigatoria'; end if;
  update public.crm_closing_milestones set status=p_payload->>'status',due_at=(p_payload->>'due_at')::timestamptz,
   external_role=p_payload->>'external_role',reference=btrim(p_payload->>'reference'),decision=p_payload->>'decision',revision=revision+1
   where case_id=c.id and stage=m.stage;
 end if;
 v:=v+1;
 insert into public.crm_closing_milestone_history(case_id,revision,actor_id,snapshot)
 values(c.id,v,u,jsonb_build_object('case_revision',c.revision,'milestones',(select jsonb_agg(to_jsonb(x) order by position) from public.crm_closing_milestones x where case_id=c.id)));
 result:=jsonb_build_object('case_id',c.id,'revision',v);
 insert into public.crm_closing_milestone_requests values(u,p_request,p_payload,result);
 return result;
end $$;
revoke all on function public.crm_closing_milestones_read(uuid),public.crm_closing_milestones_command(uuid,jsonb) from public,anon;
grant execute on function public.crm_closing_milestones_read(uuid),public.crm_closing_milestones_command(uuid,jsonb) to authenticated;
commit;
