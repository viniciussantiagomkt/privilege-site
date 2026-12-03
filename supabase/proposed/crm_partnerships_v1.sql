-- PROPOSED ONLY. Never apply through the active migration chain without review.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table public.crm_partnerships (
 id uuid primary key,
 owner_id uuid not null references auth.users(id),
 partner_id uuid not null references auth.users(id),
 property_id bigint not null references public.properties(id),
 status text not null check (status in ('pending','active','revoked')),
 revision integer not null check (revision > 0),
 version integer not null check (version > 0),
 created_at timestamptz not null default now(),
 check (owner_id <> partner_id)
);
create unique index crm_partnership_open_pair on public.crm_partnerships(property_id,owner_id,partner_id) where status <> 'revoked';
create index crm_partnership_partner on public.crm_partnerships(partner_id,id);
create index crm_partnership_owner on public.crm_partnerships(owner_id,id);

create table public.crm_partnership_versions (
 partnership_id uuid not null references public.crm_partnerships(id),
 version integer not null,
 author_id uuid not null references auth.users(id),
 terms text not null check (length(trim(terms)) between 1 and 2000),
 reason text not null check (length(trim(reason)) between 1 and 500),
 partner_percentage numeric(5,2) check (partner_percentage between 0 and 100),
 created_at timestamptz not null default now(),
 primary key(partnership_id,version)
);
create table public.crm_partnership_events (
 id bigint generated always as identity primary key,
 partnership_id uuid not null references public.crm_partnerships(id),
 version integer not null,
 revision integer not null,
 actor_id uuid not null references auth.users(id),
 action text not null check (action in ('invite','revise','approve','accept','review','revoke')),
 request_id uuid not null,
 request jsonb not null,
 result jsonb not null,
 created_at timestamptz not null default now(),
 unique(actor_id,request_id),
 unique(partnership_id,revision),
 foreign key(partnership_id,version) references public.crm_partnership_versions(partnership_id,version)
);

create function crm_private.partnership_append_only() returns trigger
language plpgsql set search_path='' as $$
begin raise exception 'Append-only partnership history' using errcode='42501'; end $$;
create trigger crm_partnership_versions_immutable before update or delete on public.crm_partnership_versions
 for each row execute function crm_private.partnership_append_only();
create trigger crm_partnership_events_immutable before update or delete on public.crm_partnership_events
 for each row execute function crm_private.partnership_append_only();
revoke all on function crm_private.partnership_append_only() from public,anon,authenticated;

alter table public.crm_partnerships enable row level security;
alter table public.crm_partnership_versions enable row level security;
alter table public.crm_partnership_events enable row level security;
create policy crm_partnership_participant on public.crm_partnerships for select to authenticated
 using (crm_private.eligible_broker(auth.uid()) and auth.uid() in (owner_id,partner_id));
create policy crm_partnership_version_participant on public.crm_partnership_versions for select to authenticated
 using (exists(select 1 from public.crm_partnerships p where p.id=partnership_id));
create policy crm_partnership_event_participant on public.crm_partnership_events for select to authenticated
 using (exists(select 1 from public.crm_partnerships p where p.id=partnership_id));
-- Requests/results contain only agreement data, never a property snapshot or contact.
revoke all on public.crm_partnerships,public.crm_partnership_versions,public.crm_partnership_events from public,anon,authenticated;
grant select on public.crm_partnerships,public.crm_partnership_versions,public.crm_partnership_events to authenticated;
revoke all on sequence public.crm_partnership_events_id_seq from public,anon,authenticated;

create function public.crm_partnership_list() returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='10s' as $$
begin
 if auth.uid() is null or not crm_private.eligible_broker(auth.uid()) then
  raise exception 'Not authorized' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(to_jsonb(q)) from (
  select p.*, (select to_jsonb(v) from public.crm_partnership_versions v where v.partnership_id=p.id and v.version=p.version) as conditions
  from public.crm_partnerships p where auth.uid() in (p.owner_id,p.partner_id)
  order by p.created_at desc,p.id limit 200
 ) q),'[]'::jsonb);
end $$;

create function public.crm_partnership_history(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='10s' as $$
begin
 if not coalesce(crm_private.eligible_broker(auth.uid()),false) or not exists(
 select 1 from public.crm_partnerships p where p.id=p_id and auth.uid() in(p.owner_id,p.partner_id)) then
 raise exception 'Not authorized' using errcode='42501'; end if;
 return jsonb_build_object('versions',coalesce((select jsonb_agg(to_jsonb(v) order by version) from public.crm_partnership_versions v where partnership_id=p_id),'[]'::jsonb),
 'events',coalesce((select jsonb_agg(to_jsonb(e) - 'request' - 'result' order by revision) from public.crm_partnership_events e where partnership_id=p_id),'[]'::jsonb));
end $$;

create function public.crm_partnership_options() returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='10s' as $$
begin
 if auth.uid() is null or not crm_private.eligible_broker(auth.uid()) then raise exception 'Not authorized' using errcode='42501'; end if;
 return jsonb_build_object('brokers',coalesce((select jsonb_agg(to_jsonb(q)) from (
 select b.id,b.name from public.brokers b where b.id<>auth.uid() and crm_private.eligible_broker(b.id) order by b.name,b.id limit 200) q),'[]'::jsonb),
 'properties',coalesce((select jsonb_agg(to_jsonb(q)) from (
 select p.id,p.title from public.properties p where p.owner_id=auth.uid() and p.broker_id=auth.uid()
 and p.deleted_at is null and p.status='ativo' and p.workflow_status='publicado' and p.presentation_enabled
 order by p.id desc limit 200) q),'[]'::jsonb));
end $$;

create function public.crm_partnership_share(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='10s' set lock_timeout='3s' as $$
declare a public.crm_partnerships; s jsonb;
begin
 select * into a from public.crm_partnerships where id=p_id for share;
 if auth.uid() is null or not crm_private.eligible_broker(auth.uid()) or a.id is null
 or auth.uid() not in(a.owner_id,a.partner_id) or a.status<>'active'
 or not crm_private.eligible_broker(a.owner_id) or not crm_private.eligible_broker(a.partner_id) then
 raise exception 'Not authorized' using errcode='42501'; end if;
 select jsonb_build_object('title',p.title,'location',p.location,'type',p.type,'price',p.price,
 'characteristics',jsonb_build_object('bedrooms',p.bedrooms,'bathrooms',p.bathrooms,'garage',p.garage,'area',p.area))
 into s from public.properties p where p.id=a.property_id and p.owner_id=a.owner_id and p.broker_id=a.owner_id
 and p.deleted_at is null and p.status='ativo' and p.workflow_status='publicado' and p.presentation_enabled;
 if s is null then raise exception 'Not authorized' using errcode='42501'; end if;
 return s;
end $$;

-- All mutations are transactional, revision-checked and keyed by actor/request UUID.
-- Every new version suspends sharing until fresh bilateral consent and (if financial) review.
create function public.crm_partnership_change(
 p_id uuid,p_action text,p_expected_revision integer,p_request_id uuid,
 p_property_id bigint default null,p_partner_id uuid default null,
 p_terms text default null,p_percentage numeric default null,p_reason text default null
) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='10s' set lock_timeout='3s' as $$
declare a public.crm_partnerships; old_event public.crm_partnership_events;
 actor uuid:=auth.uid(); req jsonb; result jsonb; owner_ok boolean; partner_ok boolean; review_ok boolean;
begin
 if actor is null or not (crm_private.eligible_broker(actor) or
 (p_action='review' and public.can_manage_operations())) then raise exception 'Not authorized' using errcode='42501'; end if;
 if p_request_id is null or p_id is null then raise exception 'Request ID required' using errcode='22023'; end if;
 if p_action not in ('invite','revise') and (p_property_id is not null or p_partner_id is not null
  or p_terms is not null or p_percentage is not null or p_reason is not null) then
  raise exception 'Unexpected condition fields' using errcode='22023'; end if;
 if p_action='revise' and (p_property_id is not null or p_partner_id is not null) then
  raise exception 'Participants and property are immutable' using errcode='22023'; end if;
 req:=jsonb_build_object('id',p_id,'action',p_action,'revision',p_expected_revision,'property',p_property_id,
 'partner',p_partner_id,'terms',p_terms,'percentage',p_percentage,'reason',p_reason);
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||p_request_id::text,0));
 select * into old_event from public.crm_partnership_events where actor_id=actor and request_id=p_request_id;
 if found then
  if old_event.request<>req then raise exception 'Idempotency key conflict' using errcode='PT409'; end if;
  return old_event.result;
 end if;
 if p_action='invite' then
  if exists(select 1 from public.crm_partnerships where id=p_id) then
   raise exception 'Not authorized' using errcode='42501'; end if;
  if not crm_private.eligible_broker(actor) or p_partner_id is null or p_partner_id=actor
  or not crm_private.eligible_broker(p_partner_id) or not exists(select 1 from public.properties p
   where p.id=p_property_id and p.owner_id=actor and p.broker_id=actor and p.deleted_at is null
   and p.status='ativo' and p.workflow_status='publicado' and p.presentation_enabled) then
   raise exception 'Not authorized' using errcode='42501'; end if;
  if p_expected_revision is distinct from 0 then raise exception 'Stale revision' using errcode='PT409'; end if;
  insert into public.crm_partnerships(id,owner_id,partner_id,property_id,status,revision,version)
   values(p_id,actor,p_partner_id,p_property_id,'pending',1,1) returning * into a;
 else
  select * into a from public.crm_partnerships where id=p_id for update;
  if a.id is null or (p_action='review' and (not public.can_manage_operations() or actor in(a.owner_id,a.partner_id)))
   or (p_action<>'review' and actor not in(a.owner_id,a.partner_id)) then
   raise exception 'Not authorized' using errcode='42501'; end if;
  if p_action='approve' and actor<>a.owner_id or p_action='accept' and actor<>a.partner_id then
   raise exception 'Not authorized' using errcode='42501'; end if;
  if a.revision is distinct from p_expected_revision then raise exception 'Stale revision' using errcode='PT409'; end if;
  if a.status='revoked' then raise exception 'Agreement revoked' using errcode='PT409'; end if;
  if p_action<>'revoke' and (not crm_private.eligible_broker(a.owner_id) or not crm_private.eligible_broker(a.partner_id)
   or not exists(select 1 from public.properties p where p.id=a.property_id and p.owner_id=a.owner_id and p.broker_id=a.owner_id
    and p.deleted_at is null and p.status='ativo' and p.workflow_status='publicado' and p.presentation_enabled)) then
   raise exception 'Not authorized' using errcode='42501'; end if;
  if p_action='revise' then
   a.version:=a.version+1; a.status:='pending';
  elsif p_action='revoke' then a.status:='revoked';
  elsif p_action in ('approve','accept','review') then
   if exists(select 1 from public.crm_partnership_events where partnership_id=a.id and version=a.version and action=p_action) then
    raise exception 'Already confirmed' using errcode='PT409'; end if;
  else raise exception 'Unknown action' using errcode='22023'; end if;
  a.revision:=a.revision+1;
 end if;
 if p_action in ('invite','revise') then
  if p_terms is null or length(trim(p_terms)) not between 1 and 2000 or p_reason is null
   or length(trim(p_reason)) not between 1 and 500 or (p_percentage is not null and
    (p_percentage<0 or p_percentage>100 or p_percentage<>round(p_percentage,2))) then
   raise exception 'Invalid conditions' using errcode='22023'; end if;
  insert into public.crm_partnership_versions(partnership_id,version,author_id,terms,reason,partner_percentage)
   values(a.id,a.version,actor,p_terms,p_reason,p_percentage);
 end if;
 if p_action in ('approve','accept','review') then
  select exists(select 1 from public.crm_partnership_events where partnership_id=a.id and version=a.version and action='approve') or p_action='approve',
   exists(select 1 from public.crm_partnership_events where partnership_id=a.id and version=a.version and action='accept') or p_action='accept',
   exists(select 1 from public.crm_partnership_events where partnership_id=a.id and version=a.version and action='review') or p_action='review'
   or (select partner_percentage is null from public.crm_partnership_versions where partnership_id=a.id and version=a.version)
   into owner_ok,partner_ok,review_ok;
  if owner_ok and partner_ok and review_ok then a.status:='active'; end if;
 end if;
 update public.crm_partnerships set status=a.status,revision=a.revision,version=a.version where id=a.id;
 result:=to_jsonb(a);
 insert into public.crm_partnership_events(partnership_id,version,revision,actor_id,action,request_id,request,result)
 values(a.id,a.version,a.revision,actor,p_action,p_request_id,req,result);
 return result;
end $$;

-- A narrow review queue exposes negotiated terms, never clients or property content.
create function public.crm_partnership_review_queue() returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='10s' as $$
begin
 if auth.uid() is null or not public.can_manage_operations() then raise exception 'Not authorized' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(to_jsonb(q)) from (
 select p.id,p.revision,p.version,v.terms,v.partner_percentage,v.reason from public.crm_partnerships p
 join public.crm_partnership_versions v on v.partnership_id=p.id and v.version=p.version
 where p.status='pending' and v.partner_percentage is not null and auth.uid() not in(p.owner_id,p.partner_id)
 and not exists(select 1 from public.crm_partnership_events e where e.partnership_id=p.id and e.version=p.version and e.action='review')
 order by p.created_at,p.id limit 200) q),'[]'::jsonb);
end $$;

revoke all on function public.crm_partnership_list(),public.crm_partnership_history(uuid),public.crm_partnership_options(),
 public.crm_partnership_share(uuid),public.crm_partnership_review_queue(),
 public.crm_partnership_change(uuid,text,integer,uuid,bigint,uuid,text,numeric,text) from public,anon,authenticated;
grant execute on function public.crm_partnership_list(),public.crm_partnership_history(uuid),public.crm_partnership_options(),
 public.crm_partnership_share(uuid),public.crm_partnership_review_queue(),
 public.crm_partnership_change(uuid,text,integer,uuid,bigint,uuid,text,numeric,text) to authenticated;
commit;
