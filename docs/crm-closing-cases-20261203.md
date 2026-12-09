# Bounded financing/document cases v1

Base: `66e8ae2bf2b5c0c2c1fe03ac7223548c860da851`. Isolated implementation; parent owns navigation and integration. No existing module, historical schema or migration chain changed. SQL is proposed only, not applied remotely.

## Integration

Mount the named `ClosingCases` export from `components/crm/ClosingCases.tsx` inside the existing Workspace provider on the Deals surface. It uses the existing session and proposals/clients/properties snapshots only to offer known own proposals; the server independently authorizes every operation. Parent must load those snapshots on any alternative route. Component owns its RPC loading and does not require Workspace/model changes. Identity/role changes remount private state. Backend absence blocks creation; errors discard visible stale data and require refresh. No localStorage/demo persistence fallback.

## Exact APIs

- `crm_closing_list(p_before timestamptz default null, p_before_id uuid default null) -> setof crm_closing_cases`: own currently authorized cases, 100 per page, descending `(created_at,id)`. Pass both cursor fields from the final row for the next page.
- `crm_closing_detail(p_case uuid) -> jsonb`: `{case,items,history}` with ascending history revision and full metadata snapshots. Unauthorized/missing/stale case raises `42501`.
- `crm_closing_command(p_request uuid,p_payload jsonb) -> jsonb`: `{case_id,revision}`. Authenticated current owner only, SECURITY DEFINER with empty search_path and explicit authorization; no arbitrary owner/recipient parameters. Commands below.
- `crm_closing_followups() -> integer`: manually check up to 100 eligible overdue cases; inserts owner-only existing notifications, unique per case revision. Repeating is safe; subsequent calls reach remaining cases. No scheduler, external delivery or bank integration.

Command payloads (all keys outside the selected command are rejected):

```text
create:    {action,proposal_id,kind,due_at}
add_item:  {action,case_id,revision,label,due_at}
mark_item: {action,case_id,revision,item_id,item_revision,status,due_at}
phase:     {action,case_id,revision,phase}
deadline:  {action,case_id,revision,due_at}
```

`action` is the command name. `kind`: financiamento/documentacao. Item `label`: identidade/comprovacao/imovel/formulario/retorno. Item `status`: pendente/conferido/dispensado. Deadlines are required finite timestamptz values. Dates in the UI are local and sent as ISO instants. Each case revision increments once per mutation; item revisions increment on mark/reschedule. Reuse the same request UUID and identical payload after uncertain transport outcome: original result is replayed without history/notification duplication. Different payload on that key or stale case/item revision raises `PT409` (HTTP 409 in PostgREST), not a database serialization error. These three explicit business conflicts must not trigger automatic serialization retries. Native database serialization errors remain `40001` and are not caught or remapped. Replays are reauthorized against current links. Case row locks serialize simultaneous revisions; linked proposal/client/property rows are share-locked during writes.

## Schemas and authorization

- `public.crm_closing_cases`: UUID id/owner_id; non-null bigint proposal_id/client_id/property_id FKs; kind, phase, due_at, revision, created_at, updated_at.
- `public.crm_closing_items`: UUID id/case_id FK; controlled label/status, due_at, revision; unique `(case_id,label)` (maximum five categories).
- `public.crm_closing_history`: case_id FK, revision composite PK, actor_id FK, action, happened_at, immutable metadata snapshot. Mutation history is append-only; no deletion endpoint.
- `public.crm_closing_requests`: `(actor_id,request_id)` PK, exact payload/result; no client SELECT or writes; append-only replay ledger.

RLS on all four tables; authenticated SELECT only on cases/items/history. No authenticated/anon direct INSERT/UPDATE/DELETE. History and request ledger also have mutation-denial triggers. Helpers in `crm_private`: `closing_allowed(crm_closing_cases)` and `closing_immutable()`. The former must be executable by authenticated for RLS and returns only authorization boolean; trigger helper is not callable by clients.

Authorization uses existing `can_manage_commercial()` plus exact current owner, own proposal, own nondeleted client and own nondeleted property (owner_id OR broker_id), with exact unchanged proposal links. Null, missing, changed or foreign relationships fail closed. Management roles never receive a private-portfolio bypass. Ownership cannot be reassigned; accepting delegated responsibility is outside v1. Cases intentionally remain private even if managers can access unrelated review queues.

Notifications reuse existing `notifications(user_id,title,description,type,entity_type,entity_id,target_path,event_key)` and its partial unique `(user_id,event_key)` index. Inserts occur only inside the narrow authenticated commands, with fixed content and recipient auth.uid(); existing table permissions/RLS remain untouched. `entity_type=proposal`, `entity_id=proposal_id`, `target_path=/admin/fechamento` for both mutation and overdue notifications; parent owns this route and may add a case-specific navigation intent later. No task integration: avoids unsafe marker-based links and duplicate side effects.

## Lifecycle and Limits

coleta -> analise/pendencia/cancelado; analise -> coleta/pendencia/aprovado/cancelado; pendencia -> coleta/analise/cancelado; aprovado -> pendencia/concluido/cancelado. Terminal states are immutable through RPC. Approved/completed require at least one item and no pending items. UI names aprovado as **Checklist aprovado (manual)**. This is not actual credit approval, a loan simulator, verified identity, document storage/upload, signature or bank decision. Labels are controlled categories, never filenames, free-text personal data or financial PII. Existing SaleReview remains independent.

Scope is the operational portion of roadmap stage 10, not completion of that entire roadmap stage. Existing grants/schema and notification index are prerequisites; this proposed SQL is not a migration or deploy instruction. Focused PGlite tests use synthetic compatible prerequisite tables/auth roles. A separate historical test loads the full versioned 20261019 fixture and all actual post-snapshot migrations, then executes the new SQL and complete flow under authenticated with synthetic A/B users and real existing authorization/notification schema. It is not a production clone or Supabase Auth/Storage emulator. No remote runtime access was used in development/tests; app RPCs use the existing configured client only when parent mounts the component. No servers started.

## Verification

`node --test tests/crm-closing*.test.mjs`: 11 tests: real local PGlite persistent lifecycle, historical schema compatibility, metadata snapshots, revisions, PT409 business conflicts, unchanged 40001 propagation (serialization fault injection), owner A/B and manager/admin privacy, valid unauthorized payloads producing 42501, anon denial, stale/null/foreign references, immutable history, rollback, deadline notifications with `/admin/fechamento` targets and client fail-closed rendering. Tests use only in-memory databases and synthetic identities. TypeScript (`tsc --noEmit --incremental false`) and targeted ESLint passed separately; no browser/server workflow was run. Parent's durable PGlite adapter can discover all four explicit RPC names; parameters use only UUID/JSONB/timestamptz, and no dynamic SQL identifiers are accepted by these RPCs. Follow-up leaves UI, helpers, RPC signatures and parent files unchanged; SQL remains proposed only.
