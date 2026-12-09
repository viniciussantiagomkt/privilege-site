-- PROPOSED ONLY. Staging-wide business release; requires explicit approval of this impact.
-- Preserves original portfolio RLS and the restricted-preview Storage/media controls.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $$declare t text; begin
 if to_regprocedure('crm_private.preview_reject_write()') is null then raise exception 'Restricted staging baseline required' using errcode='55000'; end if;
 foreach t in array array['proposals','negotiations','sales','sale_confirmations'] loop
  if not exists(select 1 from pg_trigger where tgrelid=('public.'||t)::regclass and tgname='crm_preview_no_write' and tgfoid='crm_private.preview_reject_write()'::regprocedure and not tgisinternal)
   or not exists(select 1 from pg_policy where polrelid=('public.'||t)::regclass and polname='crm_preview_no_business' and not polpermissive and pg_get_expr(polqual,polrelid)='false' and pg_get_expr(polwithcheck,polrelid)='false') then
   raise exception 'Business baseline diverged' using errcode='55000'; end if;
  -- Remove only the previously manifested blanket deny, not the private-portfolio policies.
  execute format('drop trigger crm_preview_no_write on public.%I',t);
  execute format('drop policy crm_preview_no_business on public.%I',t);
 end loop;
end $$;
-- Existing bodies still enforce session/role and independent financial review.
grant execute on function public.crm_review_sale(bigint,integer,text,text),public.crm_sale_review_queue(),public.crm_management_metrics(integer) to authenticated;
-- No Storage policy/owner, media statement trigger, media RPC grant or property-media guard changes.
commit;
