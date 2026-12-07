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
  Existing page/form ownership cannot be replaced by another owner. Stores only
  IDs, exact scope/destination/mode, permission approver and opt-in metadata.
  Call with enabled=false to revoke. Changes require owner reapproval.
- `crm_ingest_meta_lead(page_id,form_id,provider_lead_id,contact_name,contact_phone)`:
  service-only RPC. No actor parameter or fabricated claims. Returns replay flag
  only. Rechecks active campaign, scope, ownership, live approver and broker,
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
PostgreSQL race/load test. Such staging validation remains activation-blocking.
`npx tsc --noEmit` validates integration types. No external documentation fetch
was made, honoring the no-external-requests restriction; provider permission and
version support must be reconfirmed against official Meta docs before activation.
