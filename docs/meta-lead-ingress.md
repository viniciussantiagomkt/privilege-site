# Meta Lead Ads ingress (proposed, disabled)

External activation is BLOCKED pending separate approval, SQL review/application,
owner binding, provider permissions/app review, and runtime configuration. Nothing
has been applied remotely. No provider requests, deployment, push or browser used.

## Contracts

- `GET /api/integrations/meta/leads`: official subscribe challenge; constant-time
  hashed verify-token comparison; no write or provider access.
- `POST`: at most 64 KiB raw bytes, HMAC-SHA256 before JSON, at most 20 leadgen
  events, numeric provider IDs and exact server page/form allowlist. Unknown
  page/form fails before provider access. Partial batches can retry safely.
- Provider boundary: fixed `https://graph.facebook.com`, configured pinned version,
  bearer header only, redirects forbidden, 10-second timeout and 32 KiB response
  bound. Provider identity/form must match webhook. No upstream error or PII logs.
- `crm_bind_meta_leads(page_id,form_id,target_campaign,distribution_mode,
  follow_up=false,enabled=false)`: authenticated campaign OWNER only. Company
  owner must have operations permission; personal owner must be eligible broker.
  A trusted database operator must first provision an enabled row in
  `crm_private.meta_lead_approvals(page_id,form_id,owner_id,campaign_id,enabled)`
  matching the externally approved owner AND campaign. Default is disabled.
  No authenticated or service-role write grant/RPC can create that approval.
  Runtime page/form/token configuration alone does not authorize an owner.
  Existing page/form ownership cannot be replaced by another owner. Stores only
  IDs, exact scope/destination/mode, permission approver and opt-in metadata.
  Call with enabled=false to revoke. Changes require owner reapproval.
- `crm_ingest_meta_lead(page_id,form_id,provider_lead_id,contact_name,contact_phone)`:
  service-only RPC. No actor parameter or fabricated claims. Returns replay flag
  only. Rechecks active campaign, scope, ownership, live approver and broker,
  and the exact private approval (also after the unit-14 shared extraction).
  Revocation or owner/campaign mismatch denies even a receipt replay.
  property availability and exact binding. Service role is never a broker.
- `configured_owner`: use existing broker destination (personal remains owned).
  `institutional_unassigned`: existing company institutional queue. No round robin
  or silent fallback if destination loses eligibility.
- Provider lead ID primary key is global; receipt row locking serializes retries.
  Lead, attribution (`meta_lead_ads` provenance), assignment audit, opted-in task
  and notification commit atomically. Existing attribution RLS remains unchanged.
  No manager/admin access to assigned or personal portfolios is added.
- Canonical phone advisory lock serializes ingress phone checks. Same phone in
  same origin/owner partition rejects for manual review, never silently merges.
  Different portfolios remain separate. This does not change manual capture's
  existing dedupe behavior. Receipts retain IDs, not raw provider payload/contact.
- Follow-up defaults off; opt-in creates only existing internal task/notification
  for assigned leads, once. Unassigned queue creates neither. No WhatsApp send.
  Intake tasks explicitly set `reserves_schedule=false`: simultaneous distinct
  leads must not compete for an exclusive Agenda slot. Legacy/manual tasks
  default to true. Visits and reserving tasks retain cross-table minute locking.

## Configuration Names Only

Credentials: `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`,
`SUPABASE_SERVICE_ROLE_KEY`; page access token in server-only
`META_LEAD_BINDINGS_JSON` entries (`page`, `form`, `token`). Never NEXT_PUBLIC.

Other configuration: `SUPABASE_URL`, `META_GRAPH_VERSION`,
`META_LEAD_INGRESS_ENABLED`, `META_LEAD_EXTERNAL_APPROVED`, `VERCEL_ENV`,
`META_LEAD_PREVIEW_APPROVED`. Both enabled and external approval must explicitly
be true. Non-production runtimes additionally require separate preview approval.
Do not reuse production bindings/credentials in preview. No automatic activation.

## SQL Dependencies

Apply only after existing campaign migration `20261029184222`, portfolio helpers
`20261019165011`, notification helper `20261028143926`, assignment rules
`20261028180043`, and phone normalizer `20261105172215` (plus their existing
foundation prerequisites). Proposed SQL intentionally extends attribution's
provenance constraint without changing manual semantics or read policies.
The ordered release remains exactly 15 units. Unit 12 owns task classification
and replaces the unit-9 trigger and visit RPC precheck; unit 14 consumes it.
No historical/applied SQL is edited.
Deployment reviewer must verify helper definitions and production schema drift.
No role changes or existing table grants are broadened.

Parent owns Campaigns/Workspace/Shell/local adapter. No UI or those modules edited.
Parent attribution TypeScript consumer currently declares manual-only provenance;
when surfacing provider attribution, parent should add `meta_lead_ads` to its
display contract. No status component was needed for this isolated backend work.

## Verification

`node --test tests/meta-lead-ingress.test.mjs`: mocked provider HTTP boundary and
actual proposed RPC execution in PGlite against existing fixture and migrations.
SQL actors are legitimate isolated fixture roles, not real Auth/HTTP evidence.
Checks include HMAC-before-parse, preview isolation, bounds, official host,
sanitized failure, dedupe/rollback, live permission loss, private portfolios,
global event collision, explicit queue routing, follow-up opt-in and paused state.
PGlite exercises row-lock/advisory-lock code but is not a multi-connection
PostgreSQL race/load test. The reusable native-PG fixture contract is in
`tests/fixtures/crm-ingress-concurrency.mjs`: load the complete historical
baseline (including the restricted historical complement) and 15 proposed units
in a fresh synthetic DB, execute `ingressFixtureSQL`, then call
`runIngressConcurrency({execute,race})`. The harness must start B after A reaches
an uncommitted post-statement barrier, use independent READ COMMITTED sessions,
and return each result as `{ok,output}` preserving SQLSTATE. All intake tasks use
the exact same fixed instant, not merely nearby real clock timestamps.
Standalone local runner: `node tests/crm-ingress-postgres-local.mjs --synthetic-local-only`.
Only loopback connections to a fresh native PostgreSQL cluster are used.
Local verification on 2026-12-09: PostgreSQL 17.11 passed all 10 scenarios,
including two distinct Meta calls in one transaction, independent concurrent
Meta/landing intake, exact fixed-instant followups, replay, canonical-phone
rollback, exclusive task/task and visit/task conflicts, and the visit RPC precheck.
The temporary synthetic cluster was stopped; no remote changes or push occurred.
`npx tsc --noEmit` validates integration types. Provider permissions and version
support must be reconfirmed against official Meta docs before activation.
No live provider API was called.
