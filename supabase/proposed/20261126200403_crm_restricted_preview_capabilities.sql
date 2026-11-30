-- PROPOSED: staging-wide restriction. Not authorized for remote execution.
-- Requires preflight identity sdpqphiooiuglywcmkxv and a verified 25-version backup.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

-- Never change managed owners or elevate the executing role to make this pass.
do $$
declare policy_grants jsonb; delegated boolean := false;
begin
 -- Only a registered, administrator-controlled Supautils GUC is evidence.
 -- An arbitrary custom setting with the same name must never authorize DDL.
 if exists(select 1 from pg_settings where name='supautils.policy_grants'
           and context='sighup' and vartype='string' and not pending_restart) then
   begin
     select setting::jsonb into policy_grants from pg_settings
       where name='supautils.policy_grants';
   exception when invalid_text_representation then
     raise exception 'Malformed Supautils policy delegation' using errcode='42501';
   end;
   if jsonb_typeof(policy_grants) is distinct from 'object' then
     raise exception 'Malformed Supautils policy delegation' using errcode='42501';
   end if;
   if jsonb_typeof(policy_grants -> current_user)='array' then
     delegated := (policy_grants -> current_user) ? 'storage.objects'
       and not exists(select 1 from jsonb_array_elements(policy_grants -> current_user) v
                      where jsonb_typeof(v) <> 'string');
   end if;
 end if;
 if not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='storage' and c.relname='objects' and c.relrowsecurity
   and has_schema_privilege(current_user,n.oid,'USAGE')
   and (pg_has_role(current_user,c.relowner,'USAGE') or
        (select rolsuper from pg_roles where rolname=current_user) or delegated)) then
   raise exception 'Authorized Storage policy executor required' using errcode='42501';
 end if;
 -- Policy delegation applies ONLY to Storage policies, not other DDL or REVOKE.
 if not has_schema_privilege(current_user,'public','USAGE') or
    not has_language_privilege(current_user,'plpgsql','USAGE') or
    not has_schema_privilege(current_user,'crm_private','CREATE') or
    not has_schema_privilege(current_user,'crm_private','USAGE') or
    (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relname in ('properties','property_images','property_videos',
       'asset_versions','asset_relations','proposals','negotiations','sales','sale_confirmations')
       and pg_has_role(current_user,c.relowner,'USAGE')) <> 9 or
    exists(select 1 from unnest(array[
      'public.crm_review_sale(bigint,integer,text,text)', 'public.crm_sale_review_queue()',
      'public.crm_management_metrics(integer)', 'public.crm_save_property_media(bigint,text[],text[])'
    ]) signature left join pg_proc p on p.oid=to_regprocedure(signature)
    where p.oid is null or not pg_has_role(current_user,p.proowner,'USAGE')) then
   raise exception 'Independent authorization for public DDL and function ACLs required' using errcode='42501';
 end if;
 if (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relname in ('proposals','negotiations','sales','sale_confirmations')
       and c.relrowsecurity) <> 4 then
   raise exception 'Business RLS precondition changed' using errcode='55000';
 end if;
end $$;

create policy crm_preview_no_media_insert on storage.objects as restrictive
for insert to public with check(bucket_id not in ('crm-property-images','crm-marketing'));
create policy crm_preview_no_media_update on storage.objects as restrictive
for update to public using(bucket_id not in ('crm-property-images','crm-marketing'))
with check(bucket_id not in ('crm-property-images','crm-marketing'));
create policy crm_preview_no_media_delete on storage.objects as restrictive
for delete to public using(bucket_id not in ('crm-property-images','crm-marketing'));

-- Statement triggers also protect links/business writes through SECURITY DEFINER
-- entrypoints, where ordinary RLS may be bypassed by the function owner.
create function crm_private.preview_reject_write() returns trigger
language plpgsql security invoker set search_path=pg_catalog as $$ begin
 raise exception 'Operation unavailable in restricted staging preview' using errcode='42501';
end $$;
revoke all on function crm_private.preview_reject_write() from public,anon,authenticated,service_role;
do $$ declare t text; begin
 foreach t in array array['property_images','property_videos','asset_versions','asset_relations',
   'proposals','negotiations','sales','sale_confirmations'] loop
   execute format('create trigger crm_preview_no_write before insert or update or delete or truncate on public.%I for each statement execute function crm_private.preview_reject_write()',t);
 end loop;
 foreach t in array array['proposals','negotiations','sales','sale_confirmations'] loop
   execute format('create policy crm_preview_no_business on public.%I as restrictive for all to public using(false) with check(false)',t);
 end loop;
end $$;

create function crm_private.preview_preserve_media() returns trigger
language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if tg_op='INSERT' then
   if cardinality(new.images)>0 or cardinality(new.videos)>0 or
      nullif(new.main_image_url,'') is not null or nullif(new.video_url,'') is not null or
      nullif(new.virtual_tour_url,'') is not null or nullif(new.og_image,'') is not null then
     raise exception 'New media unavailable in restricted staging preview' using errcode='42501';
   end if;
 elsif (new.images,new.videos,new.main_image_url,new.video_url,new.virtual_tour_url,new.og_image)
       is distinct from (old.images,old.videos,old.main_image_url,old.video_url,old.virtual_tour_url,old.og_image) then
   raise exception 'Media changes unavailable in restricted staging preview' using errcode='42501';
 end if;
 return new;
end $$;
revoke all on function crm_private.preview_preserve_media() from public,anon,authenticated,service_role;
create trigger crm_preview_preserve_media before insert or update on public.properties
for each row execute function crm_private.preview_preserve_media();

-- Bodies, owners, signatures, and existing grants are not rewritten.
-- RLS restricts direct business reads; these owner-executed readers need explicit ACL denial.
revoke execute on function public.crm_review_sale(bigint,integer,text,text),
 public.crm_sale_review_queue(),public.crm_management_metrics(integer),
 public.crm_save_property_media(bigint,text[],text[])
 from public,anon,authenticated,service_role;
commit;
