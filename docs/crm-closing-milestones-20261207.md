# Closing milestones (local proposal)

Base: `19eecc25493f15916f81ad0bc7a8657ee9f6e236`. No remote access, deployment, migration application or parent edits.

## Load Order

Existing CRM schema/migrations and authorization/notification prerequisites, then `supabase/proposed/crm_closing_cases_v1.sql`, then `supabase/proposed/crm_closing_milestones_v1.sql`. Both proposed files are transactional, one-time schema additions, not rerunnable migrations. Do not apply remotely without separate authorization.

## Parent Contract

Mount named `ClosingMilestones({caseId: string})` inside the existing Workspace provider, passing the selected existing case UUID. Parent owns selection/navigation; `ClosingCases.tsx` is unchanged. Identity, role and case changes remount private state. Errors discard visible data; refresh reauthorizes. Pending transport retries retain the exact command and UUID; explicit retry safely replays it. No localStorage, upload, assignment, bank integration or mock persistence.

`crm_closing_milestones_read(p_case uuid)` returns `{case,revision,milestones,history}`. Revision zero means not initialized. `crm_closing_milestones_command(p_request uuid,p_payload jsonb)` returns `{case_id,revision}`.

Payloads:

```text
{action:'initialize',case_id,revision:0}
{action:'update',case_id,revision,stage,status,due_at,external_role,reference,decision}
```

All update fields required. States: pendente/em_andamento/bloqueado/concluido. External roles: nenhum/banco/cartorio/prefeitura/cliente; these are descriptive labels, not delegated access. Internal responsible is always the authenticated case owner, fixed at initialization. Reference is a bounded protocol identifier, not document content; no sensitive uploads. Deadlines are finite instants, edited in local time and sent as ISO.

Financing stages: simulacao -> analise_credito -> itbi -> cartorio -> registro_contrato -> entrega. Documentation starts at itbi. Each completion requires every earlier stage completed; no dispensation shortcut. Reopening requires reopening completed later stages first. Case pendencia blocks completion and recording an external approval; concluded/canceled cases reject writes. Simulacao records manual operational progress only, with no calculated rates, financial terms or generated decision. Credit completion additionally requires an explicitly manually recorded external approval and protocol; denial/pending cannot unlock registration. Decisions: nao_informada/em_analise/aprovada_externamente/negada_externamente. Nothing derives bank approval from the generic checklist or changes its phase. The generic parent workflow remains independent: this module does not retrofit its existing completion checks. Stage 10 as a whole is not declared complete.

## Safety and Concurrency

Reuse `crm_private.closing_allowed` for exact owner plus currently valid owned proposal/client/property links; management roles get no bypass. RLS SELECT only for own milestones/history. No direct writes or anon grants; ledger unreadable to clients. Existing immutable private trigger helper protects history and ledger; functions have empty search_path. RPCs use explicit authorization before replay, case row locks and share locks on linked records. Workflow revision is separate from case revision, which is captured in each history snapshot. Same request/exact payload replays once; changed payload or stale revision is PT409. Database 40001 is not caught/remapped. No notification, task or remote side effects.

## Verification

`node --test tests/crm-closing*.test.mjs`: existing closing regression suite plus new actual PGlite fixtures and client/SSR tests. New tests cover persistence, six/four stages, prerequisites, manual credit gate, blocked cases, A/B valid foreign payload 42501, RLS, anon denial, stale links, immutable history, idempotency, queued competing CAS commands, rollback and injected unchanged 40001. PGlite queues connections; this is a revision-race regression, not proof of multi-connection production deadlock behavior. Existing historical suite remains unchanged. Typecheck and targeted ESLint run locally. No browser or authenticated remote end-to-end validation; parent wiring remains parent-owned. No server started for this unmounted component.
