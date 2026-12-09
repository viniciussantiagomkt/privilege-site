-- PROPOSED ONLY: independent of the migration chain; no remote execution.
begin;
create table public.crm_closing_cases (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references auth.users(id),
 proposal_id bigint not null references public.proposals(id),
 client_id bigint not null references public.clients(id),
 property_id bigint not null references public.properties(id),
 kind text not null check(kind in ('financiamento','documentacao')),
 phase text not null default 'coleta' check(phase in ('coleta','analise','pendencia','aprovado','concluido','cancelado')),
 due_at timestamptz not null check(isfinite(due_at)),
 revision integer not null default 1 check(revision>0),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create table public.crm_closing_items (
 id uuid primary key default gen_random_uuid(),
 case_id uuid not null references public.crm_closing_cases(id),
 label text not null check(label in ('identidade','comprovacao','imovel','formulario','retorno')),
 status text not null default 'pendente' check(status in ('pendente','conferido','dispensado')),
 due_at timestamptz not null check(isfinite(due_at)),
 revision integer not null default 1 check(revision>0),
 unique(case_id,label)
);
create table public.crm_closing_history (
 case_id uuid not null references public.crm_closing_cases(id),
 revision integer not null,
 actor_id uuid not null references auth.users(id),
 action text not null,
 happened_at timestamptz not null default now(),
 snapshot jsonb not null,
 primary key(case_id,revision)
);
create table public.crm_closing_requests (
 actor_id uuid not null references auth.users(id),
 request_id uuid not null,
 payload jsonb not null,
 result jsonb not null,
 primary key(actor_id,request_id)
);
create index on public.crm_closing_cases(owner_id,created_at,id);
alter table public.crm_closing_cases enable row level security;
alter table public.crm_closing_items enable row level security;
alter table public.crm_closing_history enable row level security;
alter table public.crm_closing_requests enable row level security;

create function crm_private.closing_allowed(c public.crm_closing_cases) returns boolean
language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and public.can_manage_commercial() and c.owner_id=auth.uid()
 and exists(select 1 from public.proposals p join public.clients cl on cl.id=p.client_id
 join public.properties pr on pr.id=p.property_id
 where p.id=c.proposal_id and p.broker_id=auth.uid() and cl.broker_id=auth.uid()
 and cl.deleted_at is null and pr.deleted_at is null
 and (pr.owner_id=auth.uid() or pr.broker_id=auth.uid())
 and p.client_id=c.client_id and p.property_id=c.property_id)
$$;
revoke all on function crm_private.closing_allowed(public.crm_closing_cases) from public,anon;
grant execute on function crm_private.closing_allowed(public.crm_closing_cases) to authenticated;
create policy closing_owner on public.crm_closing_cases for select to authenticated using(crm_private.closing_allowed(crm_closing_cases));
create policy closing_items_owner on public.crm_closing_items for select to authenticated using(exists(select 1 from public.crm_closing_cases c where c.id=case_id and crm_private.closing_allowed(c)));
create policy closing_history_owner on public.crm_closing_history for select to authenticated using(exists(select 1 from public.crm_closing_cases c where c.id=case_id and crm_private.closing_allowed(c)));
revoke all on public.crm_closing_cases,public.crm_closing_items,public.crm_closing_history,public.crm_closing_requests from public,anon,authenticated;
grant select on public.crm_closing_cases,public.crm_closing_items,public.crm_closing_history to authenticated;

create function crm_private.closing_immutable() returns trigger language plpgsql set search_path='' as $$
begin raise exception using errcode='42501',message='Immutable closing history'; end $$;
revoke all on function crm_private.closing_immutable() from public,anon,authenticated;
create trigger closing_history_immutable before update or delete on public.crm_closing_history for each row execute function crm_private.closing_immutable();
create trigger closing_requests_immutable before update or delete on public.crm_closing_requests for each row execute function crm_private.closing_immutable();

create function public.crm_closing_list(p_before timestamptz default null, p_before_id uuid default null) returns setof public.crm_closing_cases
language sql stable security invoker set search_path='' as $$
 select c.* from public.crm_closing_cases c where p_before is null or (c.created_at,c.id)<(p_before,p_before_id)
 order by c.created_at desc,c.id desc limit 100
$$;
create function public.crm_closing_detail(p_case uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare c public.crm_closing_cases;
begin
 select * into c from public.crm_closing_cases where id=p_case;
 if not found or not crm_private.closing_allowed(c) then raise exception using errcode='42501',message='Case unavailable'; end if;
 return jsonb_build_object('case',to_jsonb(c),'items',coalesce((select jsonb_agg(to_jsonb(i) order by i.label) from public.crm_closing_items i where i.case_id=c.id),'[]'::jsonb),
 'history',coalesce((select jsonb_agg(to_jsonb(h) order by h.revision) from public.crm_closing_history h where h.case_id=c.id),'[]'::jsonb));
end $$;

create function public.crm_closing_command(p_request uuid,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 u uuid:=auth.uid(); c public.crm_closing_cases; i public.crm_closing_items;
 r public.crm_closing_requests; a text:=p_payload->>'action'; out_result jsonb; next_phase text;
begin
 if u is null or not public.can_manage_commercial() then raise exception using errcode='42501',message='Authentication required'; end if;
 if p_request is null then raise exception using errcode='22023',message='Request required'; end if;
 -- Serialize retries before checking revisions; a lost response can be safely replayed.
 perform pg_advisory_xact_lock(hashtextextended(u::text||p_request::text,0));
 select * into r from public.crm_closing_requests where actor_id=u and request_id=p_request;
 if found then
  select * into c from public.crm_closing_cases where id=(r.result->>'case_id')::uuid;
  if not found or not crm_private.closing_allowed(c) then raise exception using errcode='42501',message='Case unavailable'; end if;
  if r.payload<>p_payload then raise exception using errcode='PT409',message='Request payload conflict'; end if;
  return r.result;
 end if;
 if a='create' then
  select u,p.id,p.client_id,p.property_id into c.owner_id,c.proposal_id,c.client_id,c.property_id
  from public.proposals p where p.id=(p_payload->>'proposal_id')::bigint for share;
  if c.proposal_id is null or not crm_private.closing_allowed(c) then raise exception using errcode='42501',message='Proposal unavailable'; end if;
 else
  select * into c from public.crm_closing_cases where id=(p_payload->>'case_id')::uuid for update;
  if not found or not crm_private.closing_allowed(c) then raise exception using errcode='42501',message='Case unavailable'; end if;
  if c.revision is distinct from (p_payload->>'revision')::integer then raise exception using errcode='PT409',message='Revision conflict'; end if;
  if c.phase in ('concluido','cancelado') then raise exception using errcode='22023',message='Case closed'; end if;
 end if;
 -- Keep linked ownership stable until the mutation commits.
 perform p.id from public.proposals p join public.clients cl on cl.id=p.client_id
 join public.properties pr on pr.id=p.property_id where p.id=c.proposal_id for share of p,cl,pr;
 if not crm_private.closing_allowed(c) then raise exception using errcode='42501',message='Linked portfolio changed'; end if;
 if jsonb_typeof(p_payload)<>'object' or exists(select 1 from jsonb_object_keys(p_payload) k where not k=any(case a
 when 'create' then array['action','proposal_id','kind','due_at']
 when 'add_item' then array['action','case_id','revision','label','due_at']
 when 'mark_item' then array['action','case_id','revision','item_id','item_revision','status','due_at']
 when 'phase' then array['action','case_id','revision','phase']
 when 'deadline' then array['action','case_id','revision','due_at'] else array[]::text[] end)) then
 raise exception using errcode='22023',message='Unsupported metadata'; end if;
 if a='create' then
  if p_payload->>'kind' not in ('financiamento','documentacao') or p_payload->>'kind' is null or p_payload->>'due_at' is null then raise exception using errcode='22023',message='Kind and deadline required'; end if;
  insert into public.crm_closing_cases(owner_id,proposal_id,client_id,property_id,kind,due_at)
  values(u,c.proposal_id,c.client_id,c.property_id,p_payload->>'kind',(p_payload->>'due_at')::timestamptz) returning * into c;
 elsif a='add_item' then
  insert into public.crm_closing_items(case_id,label,due_at) values(c.id,p_payload->>'label',(p_payload->>'due_at')::timestamptz);
 elsif a='mark_item' then
  select * into i from public.crm_closing_items where id=(p_payload->>'item_id')::uuid and case_id=c.id for update;
  if not found then raise exception using errcode='42501',message='Item unavailable'; end if;
  if i.revision is distinct from (p_payload->>'item_revision')::integer then raise exception using errcode='PT409',message='Item revision conflict'; end if;
  update public.crm_closing_items set status=p_payload->>'status',due_at=(p_payload->>'due_at')::timestamptz,revision=revision+1 where id=i.id;
 elsif a='phase' then
  next_phase:=p_payload->>'phase';
  if next_phase is null or not(next_phase=any(case c.phase
   when 'coleta' then array['analise','pendencia','cancelado']
   when 'analise' then array['coleta','pendencia','aprovado','cancelado']
   when 'pendencia' then array['coleta','analise','cancelado']
   when 'aprovado' then array['pendencia','concluido','cancelado'] else array[]::text[] end)) then raise exception using errcode='22023',message='Invalid phase transition'; end if;
  if next_phase in ('aprovado','concluido') and (not exists(select 1 from public.crm_closing_items where case_id=c.id) or exists(select 1 from public.crm_closing_items where case_id=c.id and status='pendente')) then raise exception using errcode='22023',message='Checklist incomplete'; end if;
  c.phase:=next_phase;
 elsif a='deadline' then
  c.due_at:=(p_payload->>'due_at')::timestamptz;
 else raise exception using errcode='22023',message='Unknown command'; end if;
 if a<>'create' then
  update public.crm_closing_cases set phase=c.phase,due_at=c.due_at,revision=revision+1,updated_at=now() where id=c.id returning * into c;
 end if;
 insert into public.crm_closing_history(case_id,revision,actor_id,action,snapshot)
 values(c.id,c.revision,u,a,jsonb_build_object('case',to_jsonb(c),'items',coalesce((select jsonb_agg(to_jsonb(x) order by x.label) from public.crm_closing_items x where x.case_id=c.id),'[]'::jsonb)));
 -- Only this authenticated owner is notified. No arbitrary recipient or content.
 insert into public.notifications(user_id,title,description,type,entity_type,entity_id,target_path,event_key)
 values(u,'Acompanhamento de fechamento','Prazo ou checklist atualizado; consulte seus casos.','closing_case','proposal',c.proposal_id,'/admin/fechamento','closing:'||c.id||':'||c.revision);
 out_result:=jsonb_build_object('case_id',c.id,'revision',c.revision);
 insert into public.crm_closing_requests values(u,p_request,p_payload,out_result);
 return out_result;
end $$;
create function public.crm_closing_followups() returns integer
language plpgsql security definer set search_path='' as $$
declare n integer;
begin
 if auth.uid() is null or not public.can_manage_commercial() then raise exception using errcode='42501',message='Authentication required'; end if;
 insert into public.notifications(user_id,title,description,type,entity_type,entity_id,target_path,event_key)
 select auth.uid(),'Prazo de fechamento vencido','Revise os prazos do caso e das pendencias.','closing_case','proposal',c.proposal_id,'/admin/fechamento','closing-due:'||c.id||':'||c.revision
 from public.crm_closing_cases c where crm_private.closing_allowed(c) and c.phase not in ('concluido','cancelado')
 and (c.due_at<=now() or exists(select 1 from public.crm_closing_items i where i.case_id=c.id and i.status='pendente' and i.due_at<=now()))
 and not exists(select 1 from public.notifications n where n.user_id=auth.uid() and n.event_key='closing-due:'||c.id||':'||c.revision)
 order by c.created_at,c.id limit 100
 on conflict(user_id,event_key) where event_key is not null do nothing;
 get diagnostics n=row_count;
 return n;
end $$;
revoke all on function public.crm_closing_followups() from public,anon;
grant execute on function public.crm_closing_followups() to authenticated;
revoke all on function public.crm_closing_list(timestamptz,uuid),public.crm_closing_detail(uuid),public.crm_closing_command(uuid,jsonb) from public,anon;
grant execute on function public.crm_closing_list(timestamptz,uuid),public.crm_closing_detail(uuid),public.crm_closing_command(uuid,jsonb) to authenticated;
commit;
