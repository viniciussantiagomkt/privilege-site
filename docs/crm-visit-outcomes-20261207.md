# Visit outcomes: local delivery

Base: `19eecc2`. Scope: Etapa 07, existing `visits` and `tasks`; no parallel calendar. No remote calls, deployment, account/auth changes, external messaging or browser automation. SQL remains proposed only.

## Integration Order

1. Apply the historical migrations in filename order (the local test starts from `tests/fixtures/crm-schema-20261019.sql` and applies every migration from `20261019` onward).
2. Apply `supabase/proposed/crm_visit_outcomes_v1.sql` once, only in an authorized environment. No other proposed commercial SQL is required. Review/back up before any eventual remote application.
3. Parent integration mounts named export `VisitOutcomes()` from `components/crm/VisitOutcomes.tsx` alongside the existing Agenda, inside the existing Workspace provider. There are no props and no new route/provider.
4. Parent local adapter must route exactly `/^crm_visit_outcome_(list|detail|record)$/` to its persistent PostgreSQL RPC handler. This delivery intentionally does not edit the adapter, Agenda or parent files. An adapter that does not support these functions must return an error, never simulated success.

## RPC Contracts

All functions return JSONB. Only authenticated, active eligible brokers can use their own visit/client/property combination. Property `owner_id` AND `broker_id` must match the actor; client must be own and not deleted; property must not be deleted. Manager/admin do not gain private portfolio access. Missing, foreign or inaccessible relations yield SQLSTATE `42501`, including replays after ownership is lost.

| Function | Arguments | Result |
| --- | --- | --- |
| `crm_visit_outcome_list` | `p_before bigint = null` | At most 50 own rows descending by visit ID, including client/property labels and `outcome_revision`. Next cursor is the last ID. |
| `crm_visit_outcome_detail` | `p_id bigint, p_before_revision bigint = null` | `{visit, events}`. At most 50 events descending by revision; next cursor is the last revision. Each event includes immutable before/after snapshots, actor, timestamp and the current associated followup task, if any. |
| `crm_visit_outcome_record` | `p_id bigint, p_expected_revision bigint, p_request_id uuid, p_payload jsonb` | `{visit_id, revision, event_id, task_id, changed}`. Revision/request required; all payload keys required, including explicit nulls. |

Payload:

```json
{
  "client_id": 1,
  "property_id": 1,
  "outcome": "completed",
  "result": "Relato revisado pelo corretor",
  "reason": "Registro presencial",
  "scheduled_at": "2030-01-01T12:00:00Z",
  "occurred_at": "2026-12-07T12:00:00Z",
  "followup_due_at": "2030-01-02T12:00:00Z",
  "followup_title": "Retorno combinado"
}
```

`outcome`: `confirmed`, `completed`, `cancelled`, `absent`, `rescheduled`. Existing visit statuses remain unchanged: `confirmada`, `realizada`, `cancelada` (also absence), `remarcada`. Manual confirmation is evidenced by actor/time and the explicit `confirmed` outcome event, not a contact receipt. Completion/absence require finite, nonfuture `occurred_at`; other outcomes require null. Only rescheduling changes `scheduled_at`. Closed visits cannot reopen or move through this RPC. Result: 1-2000 trimmed characters; reason: 1-500. Optional return requires both a finite future due date and a 1-200-character title, or both null. Validation errors use `22023` (native malformed casts may use `22P02`/`22007`).

## Transaction And Compatibility

- Locks the visit and related client/property, rechecks ownership, then checks expected revision. Actor/request replay requires the identical full request, including original expected revision; it returns the original result. Reused request with a changed payload/visit/revision and stale revisions use `PT409`.
- A fresh request with an unchanged persisted outcome returns `changed:false`, null event/task IDs, and records only the idempotency receipt. It does not update the visit, write audit/history or create a task.
- Updates the actual visit, appends exactly one immutable event and optionally inserts the actual task in one transaction. `tasks.visit_outcome_event_id` is a real unique FK, not a text marker. Linked tasks retain their event/owner/client/property association and cannot be hard-deleted; normal task status/title/date editing remains supported.
- Old Agenda updates advance `outcome_revision` via trigger and append before/after history. Its unchanged updates still return the row for `.select().single()`, without history or audit noise. The existing `crm_audit_change()` function is reused: insert audit remains under `crm_visits_audit`; revision-changing updates use `crm_visit_outcome_update_audit`. No old policies or SQL files are disabled/edited.
- Shared database triggers serialize active reservations by broker for BOTH visits and tasks, including old CRUD. Collision means the same start minute, matching the existing Agenda conflict helper; this does not invent appointment durations. Inactive records release their slots. Unchanged existing reservations are not revalidated as new collisions. Conflicts use `PT409`.
- History/receipt tables have RLS enabled, no direct client grants and immutable-update/delete triggers. Narrow security-definer RPCs explicitly authorize own relations, use empty search paths and bounded reads. Browser code never receives privileged credentials.

## Verification

`node --test tests/crm-visit-outcomes-client.test.mjs tests/crm-visit-outcomes.test.mjs tests/crm-agenda-conflicts.test.mjs`: 11 tests passed. The database test runs actual historical functions/triggers, all later migrations and proposed SQL in on-disk PGlite; it closes/reopens the database to verify persistence. It covers A/B/manager/admin isolation, full payload denials, stale revision, different request reuse, exact replay/no-op audit counts, confirmation, rescheduling, absence, cancellation, task FK/uniqueness, immutable history, task insertion failure rolling back visit/history/audit/receipt, legacy CRUD revisions, cross-type conflicts and both 50-row pagination boundaries.

Client tests cover the no-props identity/session remount boundary, complete selected-visit form payload, revision/request forwarding and fail-closed RPC errors. These are component-function tests, not browser interaction or real Supabase Auth/RLS network tests. Browser automation was not performed, as requested. Parent mounting and adapter dispatch remain parent-owned integration work.

Full regression suite: `npm test`, 347 passed, zero failed/skipped. Anonymous execution and inactive broker denial are also checked in PGlite.

Dependency junction: `C:/Users/GERENCIA/Documents/Codex/crm-dev-dependency-maintenance-20261203/node_modules`. No package/lock changes. `npx tsc --noEmit` and targeted ESLint passed. No server is started for this unmounted component-only delivery.

Rollback for eventual authorized application: stop parent use first; preserve/export event/receipt data and task associations before designing any reverse migration. Do not drop the new columns/tables in an active environment or remove the FK to bypass immutable history.
