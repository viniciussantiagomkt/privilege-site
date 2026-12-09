-- LOCAL PROPOSAL ONLY: after closing cases and proposal workflow. No remote application.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
create function crm_private.proposal_closing_dependency() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if (new.client_id is distinct from old.client_id or new.property_id is distinct from old.property_id
     or new.broker_id is distinct from old.broker_id)
    and exists(select 1 from public.crm_closing_cases c where c.proposal_id=old.id) then
  raise exception 'Proposta vinculada a acompanhamento. Preserve cliente, imovel e carteira.' using errcode='PT409';
 end if;
 return new;
end $$;
revoke all on function crm_private.proposal_closing_dependency() from public,anon,authenticated;
create trigger crm_proposal_closing_dependency before update on public.proposals
 for each row execute function crm_private.proposal_closing_dependency();
commit;
