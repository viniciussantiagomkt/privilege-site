# Native PostgreSQL independent-connection regression

Run from this checkout (Node built-ins only):

```powershell
node tests/crm-operational-real-postgres.mjs --root C:/Users/GERENCIA/Documents/Codex/crm-operational-candidate-20261207
```

Omit `--root` to read SQL from this runner's checkout. No npm install is required.
The endpoint is hardcoded to `127.0.0.1:55439`, user `crm_test_owner`, executable
`C:/Program Files/PostgreSQL/17/bin/psql.exe`. Password/service defaults are disabled;
there is no Supabase, HTTP, external provider, standard-port or production access.

Each invocation creates a random UUID-named database using CREATE DATABASE without
overwrite or cleanup. Every SQL operation spawns a fresh psql process, with connect,
statement, lock and process timeouts. Concurrent calls share a future start barrier;
a separate assertion verifies different native backend PIDs. SQL errors must fail
psql through ON_ERROR_STOP. Exit 0 means all assertions passed; 1 means regression
or bootstrap failure; 2 means uncaught runner/infrastructure failure. Output is JSON
per test plus a summary, never raw SQL rows or database diagnostics.

Bootstrap validates the 11 fixture versions against the first 11 of the 25 active
migrations, executes the remaining 14, then the immutable restricted historical SQL,
records each of those 15 versions after its successful load using an explicit
synthetic local fixture helper, and asserts the exact sorted 26-version ledger
against buildReleasePlan before any proposal. Inserts have no conflict suppression
or overwrite. This is test bookkeeping in a new isolated database, not CLI-applied
migration evidence, remote history repair, or an official CLI dry run. The report
labels the ledger source and includes all verified versions. Bootstrap then loads
all 15 RELEASE_FILES in their exported order, Business last. buildReleasePlan
also checks the historical count and approved restricted hash. Fixture role DDL is
removed only for the exact anon/authenticated fixture statements, after creating
missing cluster roles under a cluster-wide advisory lock. Business SQL is unmodified.

The historical schema has synthetic Auth/Storage adapters. Claims are **SQL test
actors, not HTTP authentication evidence**. Synthetic owner seeding supplies actor
claims because original guards enforce ownership even for owner SQL. Runtime RPC
tests use authenticated/service_role sessions. Client ownership mutation is an
owner-only reference-revocation probe; actual consented lead transfer and archive
are tested separately through their real RPCs. No triggers/guards are disabled.

All databases are preserved. Per-run results, source SQL SHA256 hashes and full
failure diagnostics live only under:
`%LOCALAPPDATA%/PrivilegeCRM-Operations/review-fixes-20261209/crm_realpg_<uuid>`.
No dumps, credentials or private artifacts are committed. The directory follows the
current Windows user's inherited ACL; no claim of an independently audited ACL.
The harness never deletes the database or changes the running cluster configuration.

## Observed Results, 2026-12-09

Correction for all runs documented below: before the ledger fixture follow-up,
"historical 26" meant historical schema objects loaded, not 26 recorded migration
versions. Those runs asserted only the fixture's initial 11 ledger rows; raw SQL
loads did not register the remaining 14 migrations or restricted SQL. The current
runner explicitly registers and checks all 26 before proposals. Official CLI
workspace/dry-run validation remains separate in the parent.

Runner base: c3e2379. Final SQL source: parent checkout HEAD 1a34078.
Parent integration can change during work; private per-file hashes identify the
actual bytes loaded, rather than asserting HEAD alone freezes a dirty checkout.
That run returned exit 1: **9 PASS, 3 FAIL**, 12 checks total.

| Check | Result |
| --- | --- |
| Historical 26 + all 15 ordered proposals, native PG17 | PASS |
| Independent native backend PIDs | PASS |
| Synthetic seed and valid references | PASS |
| Simultaneous proposal request replay, changed-body PT409 | PASS |
| Simultaneous proposal CAS: one winner, one stale PT409 | PASS |
| Simultaneous commission receipt replay, exact 2001 cents, stale PT409 | PASS |
| Completed checklist but missing milestones prevents closing | PASS |
| Two distinct ingress events in one transaction/instant create two followups | FAIL: PT409 schedule conflict |
| Concurrent same ingress event creates one lead/attribution and one replay | PASS |
| Consented lead transfer, replay, retained assignment, logical archive | PASS |
| Proposal replay after client ownership transfer is denied | FAIL: replay was allowed |
| Deleted client denies both new proposal and old receipt replay | FAIL: new proposal denied, old receipt replay allowed |

The original c3e2379 SQL also allowed completion with missing milestones. This
assertion passes against the integrated parent. Remaining failures are deliberately
not converted into expected failures. Parent should rerun after Meta/Agenda and
reference authorization changes integrate. This is a focused regression harness,
not complete CRM authorization or end-to-end HTTP certification.

## Meta Approval Follow-Up, 2026-12-09

Rerun SQL source: parent HEAD `79751de4c1271c015c7ad954b51cfe0a2b633ea1`.
Result: **11 PASS, 2 FAIL**, 13 checks, exit 1. Historical 26 and ordered 15
proposals still load successfully, with Business last.

Both Meta binding setups now insert an exact page/form/manager-owner/campaign
approval with enabled=true using the database owner as trusted DBA baseline
provisioning. Binding itself remains an authenticated manager call. No approval
RPC, runtime privilege bypass, business SQL change or additional full ingress
fixture was introduced; the dedicated `tests/crm-ingress-postgres-local.mjs`
suite in the parent remains separate.

Ingress checks now pass for two events with exactly equal transaction-time
followup deadlines, concurrent replay of one event, and two distinct events
released together through separate psql processes/connections. The latter asserts
both calls succeed without replay and persist exactly two receipts, attributions
and non-reserving followups. A shared future barrier gives simultaneous release,
not a claim that independent transaction timestamps are byte-identical.

Only proposal receipt replay after client ownership transfer or logical deletion
still fails: current SQL allows replay instead of returning 42501. The new-proposal
denial after logical deletion passes before the old-receipt assertion fails.
These regressions remain real failures pending the separate proposal SQL fix.
Private database/artifact identifier: `crm_realpg_c6300b56afd74a1cb648fbaa1a01dcfc`.

## Ledger Fixture And Final Rerun, 2026-12-09

Final SQL source: parent HEAD `7685de55b7872c4bf08ff0bdd2236ab544c75282`
(integrated proposal replay reauthorization). Result: **13 PASS, 0 FAIL**, exit 0.
The bootstrap explicitly asserted the exact 26-version synthetic local ledger
before loading all 15 proposals in release order. All concurrency, ingress,
closing, transfer and deletion/replay checks passed. This does not replace the
parent's official CLI dry run or baseline backup/restore verification.

Private database/artifact identifier: `crm_realpg_51efcc2ca802472b84d6dd3e92a25261`.
Earlier ledger-fixture run `crm_realpg_44b4d4a1977944fda104733c9a15f7c6`
loaded SQL before the proposal patch landed and retained the two replay failures;
it is preserved separately, not overwritten or reported as the final run.

## Held-Transaction Coverage, 2026-12-09

Final SQL source: parent HEAD `9df9b232b165f25f2d3a70ddc75ac909b6bd17c7`.
Result: **16 PASS, 0 FAIL**, exit 0, including the original 13 checks and:

- Client transfer held uncommitted by the owner fixture blocks proposal replay;
  after commit, the replay fails with exactly 42501 and the proposal revision stays
  unchanged. This remains an owner-only client-reference probe, not a client
  transfer RPC claim; the legitimate consented lead-transfer RPC test is separate.
- Authenticated client archive RPC held uncommitted blocks proposal replay; after
  commit, the replay fails with exactly 42501, archive persists, revision unchanged.
- Closing milestones initialize and complete through actual RPCs. A DBA fixture
  session locks the case and removes exactly the expected entrega milestone while
  the authenticated completion command competes. After the holder commits, completion
  fails with exactly 22023; three completed milestones remain and the case is still
  aprovado at revision 5. No immutable history is deleted or trigger disabled.

Each new check uses exactly two live native sessions. The holder emits a readiness
barrier only after its mutation/row lock, and queries pg_blocking_pids from that
same connection until it observes the specifically named contender blocked by its
own backend PID. It clears the statistics snapshot on every poll. Only then does
it commit; both processes are awaited, with rollback cleanup on failure. Polling
is bounded to six seconds, barriers to ten seconds, plus the existing connection,
lock, statement and process limits. The JSON PASS evidence explicitly records two
connections, verified blocking, holder commit and the expected SQLSTATE. These
are SQL actors and are not evidence of HTTP authentication.

Final private database/artifact identifier:
`crm_realpg_367edcc7795242818ea9ca563360d057`.
Initial coverage-attempt evidence is preserved separately as
`crm_realpg_00d62d2d96ed4815b1ae2459bbd9c875` (13 PASS, 3 FAIL, exit 1).
Those three initial failures were observer timeouts caused by the harness polling
a cached pg_stat_activity snapshot, not demonstrated business SQL failures. The
corrected observer run above proves actual blocking and the final denial outcomes.
All older failed run artifacts remain untouched.
