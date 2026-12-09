-- PROPOSED ONLY: apply after the historical migrations, never remotely without approval.
begin;
set local lock_timeout='5s';
alter table public.visits add column outcome_revision bigint not null default 0 check(outcome_revision>=0),
 add column outcome_payload jsonb;
create index crm_visit_outcome_owner_page on public.visits(broker_id,id desc);

create table public.crm_visit_outcome_events (
 id bigint generated always as identity primary key,
 visit_id bigint not null references public.visits(id),
 revision bigint not null,
 actor_id uuid references auth.users(id),
 before_data jsonb not null,
 after_data jsonb not null,
 created_at timestamptz not null default now(),
 unique(visit_id,revision)
);
alter table public.tasks add column visit_outcome_event_id bigint unique references public.crm_visit_outcome_events(id);
create function crm_private.visit_outcome_task_link() returns trigger
language plpgsql set search_path='' as $$
begin
 if tg_op<>'INSERT' and old.visit_outcome_event_id is not null then
  if tg_op='DELETE' then raise exception 'Preserve linked followup' using errcode='42501'; end if;
  if row(new.visit_outcome_event_id,new.client_id,new.property_id,new.broker_id) is distinct from
     row(old.visit_outcome_event_id,old.client_id,old.property_id,old.broker_id) then
   raise exception 'Immutable followup relation' using errcode='42501'; end if;
 end if;
 if new.visit_outcome_event_id is not null and
 (tg_op='INSERT' or new.visit_outcome_event_id is distinct from old.visit_outcome_event_id) then
  if not pg_catalog.pg_has_role(current_user,(select relowner from pg_catalog.pg_class where oid='public.tasks'::regclass),'USAGE') then
   raise exception 'Use the visit outcome transaction' using errcode='42501'; end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
create trigger crm_visit_outcome_task_link before insert or update or delete on public.tasks
 for each row execute function crm_private.visit_outcome_task_link();
create table public.crm_visit_outcome_requests (
 actor_id uuid not null references auth.users(id), request_id uuid not null,
 visit_id bigint not null references public.visits(id), payload jsonb not null,
 result jsonb not null, primary key(actor_id,request_id)
);
alter table public.crm_visit_outcome_events enable row level security;
alter table public.crm_visit_outcome_requests enable row level security;
revoke all on public.crm_visit_outcome_events,public.crm_visit_outcome_requests from public,anon,authenticated;
revoke all on sequence public.crm_visit_outcome_events_id_seq from public,anon,authenticated;

create function crm_private.visit_outcome_immutable() returns trigger
language plpgsql set search_path='' as $$
begin raise exception 'Immutable visit outcome history' using errcode='42501'; end $$;
create trigger crm_visit_outcome_events_immutable before update or delete on public.crm_visit_outcome_events
 for each row execute function crm_private.visit_outcome_immutable();
create trigger crm_visit_outcome_requests_immutable before update or delete on public.crm_visit_outcome_requests
 for each row execute function crm_private.visit_outcome_immutable();

-- Invoker trigger: old Agenda writes still advance revision; only trusted RPCs set outcome data.
create function crm_private.visit_outcome_revision() returns trigger
language plpgsql set search_path='' as $$
begin
 if tg_op='INSERT' then
  if new.outcome_payload is not null or new.outcome_revision<>0 then
   raise exception 'New visits must start without outcomes' using errcode='42501'; end if;
  return new;
 end if;
 if not pg_catalog.pg_has_role(current_user,(select relowner from pg_catalog.pg_class where oid='public.visits'::regclass),'USAGE')
 and (new.outcome_payload is distinct from old.outcome_payload or new.outcome_revision is distinct from old.outcome_revision) then
  raise exception 'Use the visit outcome transaction' using errcode='42501';
 end if;
 if (to_jsonb(new)-'updated_at'-'outcome_revision') is not distinct from (to_jsonb(old)-'updated_at'-'outcome_revision') then
  return old;
 end if;
 new.outcome_revision := old.outcome_revision+1;
 new.updated_at := now();
 return new;
end $$;
create trigger crm_visit_outcome_revision before insert or update on public.visits
 for each row execute function crm_private.visit_outcome_revision();
-- Retain the existing audit function for inserts and meaningful updates. No-op UPDATE
-- must still RETURNING a row for AgendaEditor.select().single(), without a fake audit.
create or replace trigger crm_visits_audit after insert on public.visits
 for each row execute function public.crm_audit_change();
create trigger crm_visit_outcome_update_audit after update on public.visits
 for each row when(old.outcome_revision is distinct from new.outcome_revision)
 execute function public.crm_audit_change();
create function crm_private.visit_outcome_history() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into public.crm_visit_outcome_events(visit_id,revision,actor_id,before_data,after_data)
 values(new.id,new.outcome_revision,auth.uid(),to_jsonb(old),to_jsonb(new));
 return new;
end $$;
create trigger crm_visit_outcome_history after update on public.visits
 for each row when(old.outcome_revision is distinct from new.outcome_revision)
 execute function crm_private.visit_outcome_history();

-- Shared by legacy CRUD and the RPC: serialize reservations per broker, across both tables.
create function crm_private.visit_outcome_schedule_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare instant timestamptz; previous timestamptz; active boolean; was_active boolean;
begin
 if tg_table_name='visits' then
  instant:=new.scheduled_at; active:=new.status not in ('realizada','cancelada');
  if tg_op='UPDATE' then previous:=old.scheduled_at; was_active:=old.status not in ('realizada','cancelada'); end if;
 else
  instant:=new.due_at; active:=new.status<>'concluida' and new.deleted_at is null;
  if tg_op='UPDATE' then previous:=old.due_at; was_active:=old.status<>'concluida' and old.deleted_at is null; end if;
 end if;
 if not active or (tg_op='UPDATE' and was_active and instant=previous and new.broker_id is not distinct from old.broker_id) then return new; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('visit-outcome-schedule:'||new.broker_id::text,0));
 if exists(select 1 from public.visits v where v.broker_id=new.broker_id and v.status not in ('realizada','cancelada')
  and not(tg_table_name='visits' and v.id=new.id) and date_trunc('minute',v.scheduled_at)=date_trunc('minute',instant))
 or exists(select 1 from public.tasks t where t.broker_id=new.broker_id and t.status<>'concluida' and t.deleted_at is null
  and not(tg_table_name='tasks' and t.id=new.id) and date_trunc('minute',t.due_at)=date_trunc('minute',instant)) then
  raise exception 'Schedule conflict' using errcode='PT409'; end if;
 return new;
end $$;
create trigger crm_visit_outcome_schedule_guard before insert or update on public.visits
 for each row execute function crm_private.visit_outcome_schedule_guard();
create trigger crm_visit_outcome_schedule_guard before insert or update on public.tasks
 for each row execute function crm_private.visit_outcome_schedule_guard();

create function crm_private.visit_outcome_owned(p_id bigint) returns boolean
language sql stable security definer set search_path='' as $$
 select crm_private.eligible_broker(auth.uid()) and exists(
 select 1 from public.visits v join public.clients c on c.id=v.client_id
 join public.properties p on p.id=v.property_id
 where v.id=p_id and v.broker_id=auth.uid() and c.broker_id=auth.uid() and c.deleted_at is null
 and (p.owner_id=auth.uid() or p.broker_id=auth.uid()) and p.deleted_at is null)
$$;

create function public.crm_visit_outcome_list(p_before bigint default null) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='10s' as $$
begin
 if not crm_private.eligible_broker(auth.uid()) then raise exception 'Not authorized' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(to_jsonb(q) order by id desc) from (
 select v.id,v.client_id,v.property_id,v.scheduled_at,v.status,v.outcome_revision,c.name as client_name,p.title as property_title
 from public.visits v join public.clients c on c.id=v.client_id join public.properties p on p.id=v.property_id
 where v.broker_id=auth.uid() and crm_private.visit_outcome_owned(v.id) and (p_before is null or v.id<p_before)
 order by v.id desc limit 50) q),'[]'::jsonb);
end $$;
create function public.crm_visit_outcome_detail(p_id bigint,p_before_revision bigint default null) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='10s' as $$
begin
 if not crm_private.visit_outcome_owned(p_id) then raise exception 'Not authorized' using errcode='42501'; end if;
 perform 1 from public.visits where id=p_id for share;
 perform 1 from public.visits v join public.clients c on c.id=v.client_id join public.properties p on p.id=v.property_id
  where v.id=p_id for share of c,p;
 if not crm_private.visit_outcome_owned(p_id) then raise exception 'Not authorized' using errcode='42501'; end if;
 return jsonb_build_object('visit',(select to_jsonb(v) from public.visits v where id=p_id),
 'events',coalesce((select jsonb_agg(to_jsonb(q) order by revision desc) from (
 select e.*, (select to_jsonb(t) from public.tasks t where t.visit_outcome_event_id=e.id and t.broker_id=auth.uid()) as followup
 from public.crm_visit_outcome_events e where e.visit_id=p_id and (p_before_revision is null or e.revision<p_before_revision)
 order by e.revision desc limit 50) q),'[]'::jsonb));
end $$;

create function public.crm_visit_outcome_record(p_id bigint,p_expected_revision bigint,p_request_id uuid,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='10s' as $$
declare v public.visits; r public.crm_visit_outcome_requests; target_status public.visit_status;
 event_id bigint; task_id bigint; due timestamptz; scheduled timestamptz; occurred timestamptz;
 outcome text; answer jsonb; request jsonb;
begin
 if not crm_private.visit_outcome_owned(p_id) then raise exception 'Not authorized' using errcode='42501'; end if;
 if p_request_id is null or p_expected_revision is null or p_expected_revision<0 then raise exception 'Invalid request' using errcode='22023'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(auth.uid()::text||p_request_id::text,0));
 select * into v from public.visits where id=p_id for update;
 if not crm_private.visit_outcome_owned(p_id) then raise exception 'Not authorized' using errcode='42501'; end if;
 -- Hold related records against deletion/ownership changes until commit.
 perform 1 from public.clients where id=v.client_id for share;
 perform 1 from public.properties where id=v.property_id for share;
 if not crm_private.visit_outcome_owned(p_id) then raise exception 'Not authorized' using errcode='42501'; end if;
 request:=jsonb_build_object('id',p_id,'revision',p_expected_revision,'payload',p_payload);
 select * into r from public.crm_visit_outcome_requests where actor_id=auth.uid() and request_id=p_request_id;
 if found then
  if r.payload is distinct from request then raise exception 'Request reused with different payload' using errcode='PT409'; end if;
  return r.result;
 end if;
 if v.outcome_revision<>p_expected_revision then raise exception 'Visit changed; reload' using errcode='PT409'; end if;
 if p_payload is null or jsonb_typeof(p_payload)<>'object' or
 (select array_agg(k order by k) from jsonb_object_keys(p_payload) k) is distinct from
 array['client_id','followup_due_at','followup_title','occurred_at','outcome','property_id','reason','result','scheduled_at']::text[] then
  raise exception 'Full payload required' using errcode='22023'; end if;
 if (p_payload->>'client_id')::bigint is distinct from v.client_id or (p_payload->>'property_id')::bigint is distinct from v.property_id then
  raise exception 'Related records not authorized' using errcode='42501'; end if;
 outcome:=p_payload->>'outcome';
 if outcome is null or outcome not in ('confirmed','completed','cancelled','absent','rescheduled')
 or jsonb_typeof(p_payload->'result')<>'string' or length(trim(p_payload->>'result')) not between 1 and 2000
 or jsonb_typeof(p_payload->'reason')<>'string' or length(trim(p_payload->>'reason')) not between 1 and 500 then
 raise exception 'Outcome, result and reason required' using errcode='22023'; end if;
 if jsonb_typeof(p_payload->'client_id')<>'number' or jsonb_typeof(p_payload->'property_id')<>'number'
 or jsonb_typeof(p_payload->'outcome')<>'string' or jsonb_typeof(p_payload->'scheduled_at')<>'string'
 or jsonb_typeof(p_payload->'occurred_at') not in ('string','null')
 or jsonb_typeof(p_payload->'followup_due_at') not in ('string','null')
 or jsonb_typeof(p_payload->'followup_title') not in ('string','null') then
 raise exception 'Invalid payload types' using errcode='22023'; end if;
 target_status:=case outcome when 'confirmed' then 'confirmada' when 'completed' then 'realizada'
 when 'rescheduled' then 'remarcada' else 'cancelada' end;
 if v.outcome_payload=p_payload and v.status=target_status and v.scheduled_at=(p_payload->>'scheduled_at')::timestamptz then
  answer:=jsonb_build_object('visit_id',p_id,'revision',v.outcome_revision,'event_id',null,'task_id',null,'changed',false);
  insert into public.crm_visit_outcome_requests values(auth.uid(),p_request_id,p_id,request,answer);
  return answer;
 end if;
 scheduled:=(p_payload->>'scheduled_at')::timestamptz;
 occurred:=(p_payload->>'occurred_at')::timestamptz;
 due:=(p_payload->>'followup_due_at')::timestamptz;
 if scheduled is null or not isfinite(scheduled) or (outcome<>'rescheduled' and scheduled is distinct from v.scheduled_at)
 or (outcome='rescheduled' and scheduled=v.scheduled_at)
 or (outcome in ('completed','absent') and (occurred is null or not isfinite(occurred) or occurred>now()))
 or (outcome not in ('completed','absent') and occurred is not null)
 or ((due is null) <> (p_payload->>'followup_title' is null))
 or (due is not null and (not isfinite(due) or due<=now() or length(trim(p_payload->>'followup_title')) not between 1 and 200)) then
 raise exception 'Invalid dates or followup' using errcode='22023'; end if;
 target_status:=case outcome when 'confirmed' then 'confirmada' when 'completed' then 'realizada'
 when 'rescheduled' then 'remarcada' else 'cancelada' end;
 if v.status in ('realizada','cancelada') and (target_status<>v.status or scheduled<>v.scheduled_at) then
 raise exception 'Closed visit; create another appointment' using errcode='PT409'; end if;
 -- Exact no-ops were returned above; every remaining mutation creates one event.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('visit-outcome-schedule:'||auth.uid()::text,0));
  if (target_status not in ('realizada','cancelada') and exists(
   select 1 from public.visits x where x.broker_id=auth.uid() and x.id<>p_id and x.status not in ('realizada','cancelada')
   and date_trunc('minute',x.scheduled_at)=date_trunc('minute',scheduled)
   union all select 1 from public.tasks t where t.broker_id=auth.uid() and t.deleted_at is null and t.status<>'concluida'
   and date_trunc('minute',t.due_at)=date_trunc('minute',scheduled)))
   or (due is not null and (exists(select 1 from public.tasks t where t.broker_id=auth.uid() and t.deleted_at is null and t.status<>'concluida'
   and date_trunc('minute',t.due_at)=date_trunc('minute',due)) or exists(select 1 from public.visits x where x.broker_id=auth.uid()
   and x.id<>p_id and x.status not in ('realizada','cancelada') and date_trunc('minute',x.scheduled_at)=date_trunc('minute',due))
   or (target_status not in ('realizada','cancelada') and date_trunc('minute',scheduled)=date_trunc('minute',due)))) then
   raise exception 'Schedule conflict' using errcode='PT409'; end if;
  update public.visits set status=target_status,scheduled_at=scheduled,outcome_payload=p_payload where id=p_id returning * into v;
  select id into strict event_id from public.crm_visit_outcome_events where visit_id=p_id and revision=v.outcome_revision;
  if due is not null then
   insert into public.tasks(title,broker_id,client_id,property_id,due_at,visit_outcome_event_id)
   values(trim(p_payload->>'followup_title'),auth.uid(),v.client_id,v.property_id,due,event_id) returning id into task_id;
  end if;
  answer:=jsonb_build_object('visit_id',p_id,'revision',v.outcome_revision,'event_id',event_id,'task_id',task_id,'changed',true);
 insert into public.crm_visit_outcome_requests values(auth.uid(),p_request_id,p_id,request,answer);
 return answer;
end $$;

revoke all on function crm_private.visit_outcome_immutable(),crm_private.visit_outcome_revision(),crm_private.visit_outcome_history(),crm_private.visit_outcome_owned(bigint),crm_private.visit_outcome_task_link(),crm_private.visit_outcome_schedule_guard() from public,anon,authenticated;
revoke all on function public.crm_visit_outcome_list(bigint),public.crm_visit_outcome_detail(bigint,bigint),public.crm_visit_outcome_record(bigint,bigint,uuid,jsonb) from public,anon;
grant execute on function public.crm_visit_outcome_list(bigint),public.crm_visit_outcome_detail(bigint,bigint),public.crm_visit_outcome_record(bigint,bigint,uuid,jsonb) to authenticated;
commit;
