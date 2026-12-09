# Sale-linked commission ledger

Base: `66e8ae2bf2b5c0c2c1fe03ac7223548c860da851`. Local proposal only.

## Integration

Export `SaleCommissions` from `components/crm/SaleCommissions.tsx`; no props, existing Workspace required. Parent owns navigation, route/table loading and durable local server. No Shell, Deals, model, CSS, active migration, historical SQL, role definition or existing RLS changes are included.

Load `supabase/proposed/crm_sale_commissions_v1.sql` after the existing security/ownership migrations. It is standalone relative to partnerships: another beneficiary cannot be invented by passing a UUID. Without the bridge, partner plans fail with 42501, not an own-only fallback disguised as a split.

For actual broker splits, load the parallel `crm_partnerships_v1.sql`, then `crm_sale_commissions_partnership_bridge_v1.sql` after both modules. The bridge requires the actual partnership tables/versions/events. It replaces only a private fail-closed validation function and adds an agreement-version FK on the new commission table. No roles, existing policies or privileged fallback are introduced.

UI reads only `sales(id,revision,property_id)` for the current broker, under unchanged RLS, limited to 100 recent sales. Partnership choices use `crm_partnership_list()`, limited by that module. Every commission read/write uses the following two RPCs, with fixed parameter names and no SQL/identifier parameters:

| RPC | Parameters | Return |
| --- | --- | --- |
| `crm_sale_commission_command` | `p_request_id uuid, p_command jsonb` | JSON `{id, revision, movement_id}` |
| `crm_sale_commission_read` | `p_id uuid default null, p_before uuid default null` | JSON array of financial projections |

Read lists return at most 101 rows (client displays 100; extra row signals another page). Cursor is last displayed UUID. Lists omit movements/history; opening an ID returns its complete bounded history. The client refuses malformed/incomplete financial responses. A detail refusal returns 42501 for a valid foreign UUID, not an empty success. Monetary values are integer-cent **strings**, never JSON decimal money.

## Commands

All commands require `op` and a nonblank `reason` of at most 500 characters. JSON size is capped at 20 KB. Request UUID is scoped to authenticated actor. Replay of the identical command returns the original immutable receipt even after later revisions. Reuse with a different payload returns PT409. Replays do not apply another movement.

- `create`: `sale_id` (bigint decimal string), `sale_revision`, `currency: "BRL"`, `total_cents` (positive integer string), `installments: [{cents, due_date: "YYYY-MM-DD"}]`. Optional `partnership_id`, `partnership_version` require the bridge. No rate defaults or automatic creation from an estimate.
- `revise`: same terms fields plus `id`, `expected_revision`; owner only, no outstanding cash balances. Creates a new plan and installment/share rows; old rows and history remain. Resets to forecast. Existing partnership/participants cannot be dropped or swapped; a newly approved version of the same agreement can be adopted after reconciliation.
- `approve`: `id`, `expected_revision`, `sale_revision`; independent manager/admin, not either beneficiary. Requires `sale_confirmations.status='confirmed'` for the exact current sale revision and active/current agreement if applicable.
- `receipt`, `payment`: `id`, `expected_revision`, `sale_revision`, `installment_id`, `cents`, optional `beneficiary_id` (omitted means sale owner). Exact current approved sale required. A partner must explicitly select their own UUID. Payments require management.
- `reverse`: `id`, `expected_revision`, `reverses_id`, `cents`. Appends an offset against an original movement; never updates it. Partial offsets are allowed within the remaining original amount. Partner can reverse only their own receipt; payment reversals require management. Stale sale revision/revoked agreement do not prevent legitimate reconciliation.
- `cancel`: `id`, `expected_revision`; owner or management, only after all net receipt/payment balances are zero. Terminal status, with all history retained.

Named business revision/idempotency conflicts use **PT409**, never explicit native 40001. Genuine PostgreSQL serialization failures are not translated or swallowed. All authorization is evaluated in the database; UI role gates do not grant rights.

## Persistence and money

New RLS tables: `crm_sale_commissions` (one ledger per known sale), `crm_sale_commission_installments` (versioned plans), `crm_sale_commission_shares` (persisted per-installment beneficiary rights), `crm_sale_commission_movements` (append-only cash ledger), `crm_sale_commission_history` (actor/request/revision/command/result/snapshot). Direct insert/update/delete/truncate grants are revoked from browser roles. Child history/terms/movements/shares also have immutable-row triggers. Header owner/beneficiary are set from the actual sale, never a browser owner field.

BRL only, 1..99,999,999,999,999 integer cents, negotiated total no greater than the current recorded sale value. Base is explicitly the sale value at the negotiated revision. Inputs with sub-cent precision are rejected, not silently rounded. Installments (1..60) must sum exactly to the explicit total within the same transaction.

Bridge validation locks the actual active agreement, checks sale property and participants, current version, eligible brokers, explicit non-null percentage, owner approval event, partner acceptance event and independent review event. It does not infer consent from property sharing flags. Either agreement participant can be the sale broker; the counterpart percentage is complemented when the sale broker is the agreement partner.

Split rule: for ordered installments, counterpart cents = `round(cumulative_cents * counterpart_percentage / 100) - previous_rounded_cumulative_share`, using exact PostgreSQL numeric, half-up for nonnegative amounts. Owner receives the exact residual per installment. Thus both each installment and the whole total reconcile without a lost cent, including zero shares and half-cent ties. The negotiated split version/percentage and per-beneficiary amounts persist; later agreement changes never rewrite posted rights.

Receipt cap is the installment's beneficiary share, not the full installment. Net payments cannot exceed that same beneficiary's net receipts. Reversing a receipt cannot undercut existing payments. Sale and header row locks serialize caps/revisions; request advisory locks serialize same-actor replays. All effects/history commit together or roll back together. This records manual receipts/payments only: it is not a bank API, transfer, settlement confirmation or legal proof of external cash.

Persisted approval states are forecast/approved/cancelled. `commissionProgress()` derives received/payment_recorded from exact net movements, so an offset correctly lowers the displayed cash state without destroying approval/history. Partial amounts remain visible independently of completion labels.

## Access and bounds

Owner sees the ledger and controls terms. The explicitly approved counterpart sees only the financial ledger and may record/reverse own receipts. Management receives a narrow financial projection, may review independent ledgers and record/reverse payments. No commission RPC projects client details, property content, sale client IDs or private portfolio rows. Sales/clients RLS and permissions remain unchanged. Revocation stops new plans/approvals; legitimate existing financial history and reconciliation remain accessible to its participants.

There are at most two beneficiaries per ledger. More brokers/other currencies require a separately reviewed evolution. One ledger per sale is deliberate; cancellation cannot be bypassed by creating a second ledger. Before cancellation, zero-balance plans may be revised with history.

Ordinary commands stop at revision 500. The remaining bounded space is reserved for full remaining-original reversals and one cancellation. Partial reversals after that threshold are refused to avoid exhausting recovery capacity. Maximum history stays below 1,000 revisions; the test proves 498 posted receipts can all be reconciled and cancelled at revision 999. The read API therefore never truncates detail history or substitutes zero for missing movements.

## Verification

Run from repository root:

```powershell
node --test tests/crm-sale-commissions*.test.mjs
node node_modules/typescript/bin/tsc --noEmit --incremental false
node node_modules/eslint/bin/eslint.js components/crm/SaleCommissions.tsx lib/crm/sale-commissions.ts tests/crm-sale-commissions*.test.mjs
```

DB tests load the full historical schema fixture and actual private-portfolio, management and sale-ownership migrations, then the new proposal unchanged into PGlite. Bridge tests load the actual parallel partnership proposal (merged path first; sibling worktree fallback; optional explicit `CRM_PARTNERSHIP_SQL`). Missing partnership SQL is a failed dependency, not a skipped/passing mock. They create agreements via actual invitation/approval/acceptance/review RPCs, not fabricated active rows.

Coverage includes exact creation/atomic sums, no rate/consent defaults, real forecast-to-cash lifecycle, partial receipts/payments/reversals, stale sale/header/agreement versions, replay/conflict, direct-write denial and trigger immutability, anon/visitor/disabled users, valid foreign IDs, actual manager/admin authorization, beneficiary caps, cent rounding/zero rights, revision retention, revocation, and reconciliation at bounded capacity. Separate unit tests cover formatting/parser/error boundaries; their synthetic transport is explicitly not database or HTTP authorization evidence.

Final local run: 20 commission checks passed; 28 passed including existing commission-estimate and security-surface regression tests, with no failures/skips. TypeScript (`--incremental false`) and scoped ESLint passed. No build/server was started under the requested scope.

Pending parent integration: navigation and durable-server loading order, actual browser round trip, mobile/keyboard layout, and identity changes under that server. No server, remote query, remote migration, HTTP Auth test, bank connection, push, deployment or existing user change was performed here. PGlite SQL identities are synthetic local roles, not real Supabase sessions. Native multi-connection PostgreSQL contention and PostgREST behavior still need independent integration verification; row-lock/revision/replay semantics are exercised locally, not misreported as that verification.

UI uncertain transport failures keep the same command/request UUID for explicit replay and warn before page unload. They never claim rollback/success. A database rejection is shown as unapplied and requires reopening updated data. Pending intent is in-memory, not a durable offline outbox; after a forced reload with unknown outcome, reconcile persisted history before manually re-entering any movement.
