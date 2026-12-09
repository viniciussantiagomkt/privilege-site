# Proposal workflow v1

## Scope and release dependency

Base: `66e8ae2bf2b5c0c2c1fe03ac7223548c860da851`. New files only. No shared model, Deals, Shell, navigation, historical migration or active migration-chain changes. No remote writes, deploy, push, server, messaging, timer or cron.

Mount the named export `ProposalWorkflow` from `components/crm/ProposalWorkflow.tsx` in the existing authenticated `/admin/negocios` surface. It uses Workspace identity, query and routeSearch only, never its old proposal/negotiation arrays or types. Optional `client: WorkflowTransport` supports the parent's persistent adapter; default is the existing public-key Supabase client. No privileged key is required or permitted. Parent owns navigation and the durable local adapter.

**Coordinated release required:** the SQL revokes browser INSERT/UPDATE/DELETE/TRUNCATE on the existing `proposals` and `negotiations`. Parent must replace every legacy proposal/negotiation form and status dropdown, including deep-link entry points. The planned `Deals salesOnly` tab must not expose those legacy writers. Mounting another route while keeping writable legacy forms is not sufficient. Sales behavior is outside this package. Apply the proposed SQL only with that UI switch and explicit environment authorization; this work has not applied it remotely.

## Bootstrap and schemas

`supabase/proposed/crm_proposal_workflow_v1.sql` is a single transactional **proposed** change, applied once to an existing database. It is not a fresh database bootstrap or rerunnable `IF NOT EXISTS` migration. Requires the existing foundation (`auth.users`, auth helpers, `user_roles`, `brokers`, `clients`, `properties`, `proposals`, `negotiations`, `tasks`, `notifications`, `crm_automation_preferences`, `crm_private`) plus private-portfolio hardening and notification relation columns from `20261019165119_crm_property_review_notifications.sql`. The parent can load it after its partnership/case/commission proposals; it does not depend on their tables or replace their functions. Reconcile schema drift, grants and trusted SECURITY DEFINER writers before any future approved deployment.

- Reuses **public.proposals**: adds `workflow_revision bigint default 0`, `workflow_terms text default ''`, `workflow_archived_at timestamptz`.
- Reuses **public.negotiations**: adds `workflow_revision bigint default 0`, `workflow_archived_at timestamptz`. Existing `proposal_id`, `status`, `notes` remain authoritative.
- Reuses **public.crm_automation_preferences**: adds explicit opt-in `proposal_followup boolean default false` and `proposal_followup_days integer default 2`, bounded 1..30. Existing presentation preferences are preserved.
- Adds **public.crm_proposal_workflow_events**: identity `id`, owner/proposal/optional negotiation FKs, revision, operation, before/after JSON, timestamp. Unique revision per proposal or negotiation. Browser SELECT is owner-scoped under RLS; no write grants; update/delete trigger rejects even privileged accidental mutation.
- Adds **public.crm_proposal_workflow_receipts**: PK `(owner_id,request_id)`, canonical JSONB `request_body`, JSONB `result`, timestamp. No browser table privileges. Comparing full canonical request bodies avoids hash collisions. Receipt body includes kind, ID, expected revision and payload. A replay returns the original result, not a new revision.
- Reuses **public.tasks**: nullable relational `proposal_id` FK and unique `proposal_workflow_event_id` FK. No description markers. Task links cannot be detached/reassigned; automatic event attribution cannot be supplied by a browser. References match the event snapshot, so later proposal edits do not silently rewrite historical followups.
- Reuses **public.notifications**: unique nullable `proposal_workflow_event_id` FK; existing `entity_type='proposal'`, `entity_id`, `target_path='/admin/negocios?proposal=ID'` support navigation.
- Internal `crm_private.proposal_workflow_*` functions implement actor/reference checks, commands, revision guard, history, immutable records and task-link validation. All use empty search_path and qualified object references; browser EXECUTE is revoked.

Existing records keep their IDs and receive revision **0** without invented history. First successful edit produces revision 1 and an event with the real previous row. Existing `broker_id=null` proposals are preserved but hidden/uneditable, never adopted. Own proposals with missing client/property/value remain visible; the full editor must repair the required own references/value before status changes succeed. Shared/partner properties are intentionally not offered; only `owner_id=auth.uid()` or `broker_id=auth.uid()` qualifies. Management roles operate only on their own portfolio, never another broker's.

## Exact public RPC contracts

All return JSONB, are granted only to authenticated, validate active commercial identity, and run SECURITY DEFINER with empty search_path. Internal functions are not API endpoints.

| RPC | Arguments | Result |
| --- | --- | --- |
| `crm_proposal_workflow_load` | `p_proposal_id bigint default null, p_negotiation_id bigint default null` | Snapshot below; both optional, so zero-argument calls work. Requested IDs must belong to caller; otherwise strict `42501`. |
| `crm_save_proposal` | `p_id bigint, p_expected_revision bigint, p_request_id uuid, p_payload jsonb` | Complete existing proposal row with workflow fields. |
| `crm_save_negotiation` | `p_id bigint, p_expected_revision bigint, p_request_id uuid, p_payload jsonb` | Complete existing negotiation row with workflow fields. |
| `crm_proposal_workflow_status` | `p_kind text, p_id bigint, p_expected_revision bigint, p_request_id uuid, p_status text` | Updated row; kind is exactly `proposal` or `negotiation`. |
| `crm_proposal_followup_preference` | `p_enabled boolean, p_days integer, p_request_id uuid` | `{enabled:boolean,days:number}` for caller only. |

Saves create with `p_id=null,p_expected_revision=0`; updates require the loaded revision. Proposal payload whitelist: `client_id,property_id,broker_id,value,status,workflow_terms,archived`. Negotiation whitelist: `proposal_id,notes,status,archived`. Partial updates preserve omitted fields; proposal owner and negotiation parent are immutable. `archived:true/false` provides reversible deletion without erasing history. There is no hard-delete RPC. Status-only RPC requires an existing ID. Creation supplies normal editor fields, not placeholder proposal records.

`value` is a positive decimal amount, at most `999999999999.99`, at most two decimal places, no exponent/NaN/Infinity. Client sends a decimal **string** to avoid JS financial rounding. Terms/notes are limited to 10,000 characters. Supported proposal statuses are `rascunho,enviada,em_negociacao,aceita,recusada,cancelada`; negotiation statuses are `aberta,em_andamento,ganha,perdida`. Status choice does not automatically create a sale or claim settlement. One unarchived active (`aberta,em_andamento`) negotiation per proposal is checked under the proposal lock, without adding a unique index that would fail on historic duplicates; existing duplicates require owner reconciliation.

`42501`: unauthorized actor, owner, client/property, inaccessible ID, immutable relation or forbidden direct write. **`PT409`**: stale/missing expected revision, request UUID reused for different canonical content, or duplicate active negotiation. No business error raises native `40001`; genuine database serialization failures are not caught/remapped. Do not configure adapter retries for PT409. Invalid amounts, fields/preferences use `22023`; PostgreSQL enum/cast validation can also return native input errors.

Requests are serialized per owner with transaction advisory locking; existing rows are locked for update. Request receipts, row mutation, revision, event, task and notification commit or roll back together. Revision guards reject explicitly modified revisions, including from trusted old writers; triggers record any surviving trusted SECURITY DEFINER writer changes, but those writers are **not** claimed to provide the new CAS contract. No caller-settable GUC is trusted as a write bypass.

## Snapshot and coverage

Load JSON keys: `owner_id`, `proposals`, `negotiations`, `clients:[{id,name}]`, `properties:[{id,title,property_code}]`, `events`, `tasks`, `preference:{enabled,days}`, `coverage`.

`coverage` contains `proposals,negotiations,clients,properties,events,tasks`, each `{loaded,total,truncated}`; totals are database counts **within the caller's own scope**, never global. Limits: 200 proposals, 400 related negotiations, 200 clients, 200 properties, 200 events and 200 tasks. Proposals are newest by ID, selected deep-link target prioritized. Negotiations/events/tasks are scoped to loaded proposals; authorized deep-link negotiation is prioritized. Client/property options needed by loaded proposals are prioritized. UI displays partial coverage and never treats its filtered array as a complete portfolio count.

`?proposal=ID`, `?negotiation=ID`, `?novo=proposal`, `?novo=negotiation` are retained in the existing route. Specific IDs are sent to load for server ownership validation and inclusion before the editor opens. This intentionally does not use `useEntityIntent`, which consumes intentions before this independent RPC resolves. Identity/role changes remount the panel and discard pending edits, history and request UUIDs. Route changes invalidate prior snapshots. Missing RPC/incompatible response fails closed without `.from()` fallback.

**Pagination limitation:** there is no full-portfolio client/property picker pagination in v1. More than 200 options are explicitly marked partial; use authorized specific proposal/negotiation deep links to open older deals. A newly created entity outside the bounded options may require future picker pagination. History is also explicitly partial beyond 200 loaded events. Do not call this a complete export, search or aggregate report.

## Internal followup semantics

Only an explicitly opted-in owner's proposal INSERT as `enviada`, or transition from a different status to `enviada`, creates a pending task and persistent notification. No retroactive backfill on enabling preference. Same-status field edits and exact command replay produce no followup. Each new send event/revision may create one new pair, with unique event FKs preventing duplicate attribution. Both are inserted in the proposal transaction. Due time is transaction time plus opted-in days. No customer message is sent, and no timer/cron executes. Task completion remains in the existing Agenda; this surface shows linked tasks in proposal history.

## Verification

- `node --test tests/crm-proposal-workflow*.test.mjs`: real PGlite SQL positive/negative workflows plus separate client-contract checks. Uses the sanitized full historical fixture and actual October 19 portfolio/notification migrations, marketing delivery notification migration and optional lead-reason migration. Tests never replace workflow functions with stubs.
- SQL tests cover persisted proposal/negotiation CRUD/archive/restore, history, own/foreign valid references, roles (including active admin/manager own portfolios), disabled/banned/inactive users, strict error codes, revision and request conflicts, exactly-once automatic task/notification counts, transaction rollback, revoked direct writes, RLS history isolation, relational task integrity, bounded coverage and old-ID deep links.
- Client tests check exact arguments, decimal strings, retained request UUIDs, no auto-retry of PT409, missing backend fail-closed, named component and RPC-only source contract.
- `npx tsc --noEmit --incremental false` and targeted ESLint validate the new client source.

PGlite uses legitimate synthetic local fixtures/claims under PostgreSQL authenticated/anon roles; it is **not** PostgREST HTTP, real Supabase Auth, browser-layout verification, cross-session concurrency or remote authorization evidence. Parent owns the real durable-adapter/browser integration check. No dev server was started here, as requested. Full roadmap stages 09/11 (documents, commissions, sales origin, external integrations, PWA) are not claimed complete by this bounded workflow delivery.
