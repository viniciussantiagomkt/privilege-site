# Campaign landing capture, proposed v1

External activation remains BLOCKED. No remote database, provider validation,
push, deploy or browser was used. Only official Turnstile documentation was read.
All integration HTTP in tests is mocked. Parent owns configuration UI, Workspace,
Shell and local adapter; none of those or old landing/API files were changed.

## Parent contracts

1. Server-only `createLandingCapability(ownerRpc,input)` in
   `lib/server/campaign-landing.ts` generates a cryptographically random 32-byte
   token, calls the authenticated OWNER RPC with SHA-256 only, then returns
   `{bindingId,token,path}` once. Share/print the absolute configured-origin URL
   plus `path` only after successful persistence. Do not log or persist the raw
   token. Losing it requires a new binding; it cannot be reconstructed from a list.
2. `crm_create_landing_binding(target_campaign,capability_hash,expires_at,
   distribution_mode,follow_up=false)` returns UUID. Requires the authenticated
   active campaign owner, objective `leads`, method `site`, active broker or live
   operations owner as appropriate. Expiration must be within 90 days. A service
   client cannot create owner bindings. No role/claims fabrication.
3. `crm_list_landing_bindings(target_campaign)` returns actual owner-only persisted
   IDs/mode/follow-up/created/expiry/revocation metadata, never hashes or tokens.
   `crm_revoke_landing_binding(target_binding)` is owner-only and irreversible.
   Creation is explicit opt-in. Parent wires these RPCs into its configuration UI.
4. `/captacao/[token]` loads anonymous `crm_read_campaign_landing(capability_hash)`.
   Projection contains only `{subject,title}`: generic general/development labels,
   or an already-public property title. No internal campaign name, broker/owner,
   phone, IDs, development conditions, private property or hash is returned.
   Invalid, expired, revoked or unauthorized capabilities return null. A property
   must remain published, active, available for campaigns, not deleted, and within
   the campaign owner's permitted scope. Development metadata remains generic
   because developments have no separate public-publication flag.
5. `/api/integrations/campaigns/capture` accepts JSON only:
   `{token,action_id,name,phone,consent:true,turnstile,attribution}`. `action_id` is
   a UUIDv4, retained for retries. UTM allowlist is source/medium/campaign/content/
   term, 160 chars each, no controls. Duplicate UTM query fields are rejected by
   the form. Name/phone limits are 160/64; existing CRM BR phone normalizer reused.
   Body is bounded to 8 KiB; Origin must match the explicit configured HTTPS origin
   and request origin; `Sec-Fetch-Site` must be `same-origin`. No CORS wildcard.
6. Every submission, including retries, needs official server-side Turnstile
   verification. Fixed Siteverify URL, body secret (not URL), redirects forbidden,
   timeout and response bounds; checks success, hostname, action `campaign_capture`,
   five-minute age and cdata `<first32SHA256(capability)>_<action_id>`. Untrusted
   forwarded IP/Host headers are not used. New challenges can retry the same action.
   Proof hashes are globally unique in receipts, preventing concurrent proof reuse
   under different actions even during provider redemption convergence. No raw proof
   is stored. Invalid proof never reaches the service write RPC.
7. `crm_capture_landing_lead(capability_hash,action_id,contact_name,contact_phone,
   attribution,consent,proof_hash)` is executable only by `service_role`. Anonymous
   read access never grants capture. HTTP alone supplies the trusted proof hash
   after validation; passing consent/proof strings directly as anon cannot bypass it.
   Response to visitors is generic acceptance without CRM IDs or replay details;
   upstream and SQL errors are not forwarded.

## Shared transaction and SQL order

Apply `supabase/proposed/crm_landing_capture_v1.sql` AFTER the Meta proposed SQL
and all Meta dependencies: campaigns `20261029184222`, portfolio permissions
`20261019165011`, notification helper `20261028143926`, assignment rules
`20261028180043`, BR phone normalizer `20261105172215`, and their prerequisites.
No migration was applied here beyond in-memory PGlite execution.

The new SQL defines private `resolve_trusted_capture(provenance,binding_key)` and
`capture_trusted_campaign_lead(provenance,binding_key,event_id,contact_name,
contact_phone,attribution,consent,proof_hash)`. Neither helper grants execution to
anon, authenticated or service_role. They resolve binding namespaces themselves,
revalidate active campaign/method/owner/scope/destination and property permission,
and never accept an arbitrary campaign ID or actor from a public caller.

`CREATE OR REPLACE crm_ingest_meta_lead` keeps its existing signature and service
grant, fixes provenance to `meta_lead_ads`, and uses existing Meta receipts.
The original Meta SQL/source files are unchanged. Existing receipts still replay
after extraction; applying the new proposal is required to share the transaction.
Parent should account for this replacement when merging proposed SQL manually.
The landing wrapper fixes provenance to `landing_form` and uses only a landing
capability hash. Meta page/form IDs cannot address landing bindings or vice versa.

One common write path creates lead, provenance attribution, institutional assignment
audit, and explicit opt-in internal task/notification atomically. No round robin,
WhatsApp send, role changes, new read access or broadened existing table grants.
`configured_owner` preserves the campaign destination; `institutional_unassigned`
requires company institutional routing. Invalid destinations fail closed.

Landing action receipts are globally UUID-keyed, binding/payload-fingerprinted,
row-locked and record `contact-v1` consent/time. Changed payloads/bindings reject.
Canonical phone advisory lock rejects same-origin/owner-partition collisions for
manual review, never merges another portfolio. This serializes trusted ingress
only; existing manual writers retain their existing rules. Neither duplicates nor
retries repeat follow-up. Queue/personal opt-out creates no follow-up task.
Parent must extend its attribution display type with `landing_form` (and Meta's
`meta_lead_ads`) without loosening attribution RLS.

## Runtime gates and activation blockers

Configuration names only:

- `CAMPAIGN_LANDING_ENABLED`, `CAMPAIGN_LANDING_EXTERNAL_APPROVED`: both explicitly
  true before any page DB read, widget rendering or API provider/write request.
- `CAMPAIGN_LANDING_PREVIEW_APPROVED`: additional independent approval for every
  non-production runtime. Meta approval flags cannot enable this flow.
- `CAMPAIGN_LANDING_ORIGIN`: exact HTTPS origin, no path/trailing slash.
- `CAMPAIGN_TURNSTILE_SITE_KEY`: public widget key, passed explicitly to the form.
- `CAMPAIGN_TURNSTILE_SECRET_KEY`: server-only secret.
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`: server read/write
  boundaries remain distinct; never expose the service key to client code.

Before external approval, parent must exclude `/captacao/[token]` from root GTM,
Clarity and access/analytics URL logging. The existing root layout was deliberately
not edited; page-level no-referrer/noindex does not prevent a root analytics script
from inspecting the URL. Review CSP for the official Turnstile widget and apply
no-store/no-referrer headers at the parent routing layer as defense in depth.
Separate preview credentials/bindings are required; do not copy production secrets.
Provider key/hostname provisioning and independent PostgreSQL concurrency/load
validation remain pending. No fake live bindings or production readiness claim.

## Verification

- `node --test tests/campaign-landing-capture.test.mjs tests/campaign-landing-form.test.mjs tests/meta-lead-ingress.test.mjs`: 7 passed. Real proposed RPCs in PGlite with
  legitimate isolated SQL actors; mocked official provider boundary, not real Auth
  or hosted Supabase HTTP. Includes existing Meta receipts before extraction,
  namespace separation, general/development/property flows, privacy, revocation,
  expiry, disabled owners/brokers, changed method/status/destination, phone/action/
  proof collisions, consent, UTM and downstream-failure transaction rollback.
- Four existing campaign attribution/landing/performance/ads-worker suites:
  26 passed. TypeScript and targeted ESLint passed.
- Actual Next dev HTTP checks with flags disabled: capture API `503 disabled`;
  landing `200` unavailable without form/widget script. Next page intentionally
  provides a generic unavailable shell, not a public metadata/error oracle.
- Real components SSR-tested for escaping, required unchecked consent, bounded
  inputs and disabled submit before proof. No browser/screenshots or live widget
  validation performed. PGlite is not a multi-connection PostgreSQL race test.
- Local preview server: `http://127.0.0.1:3227`, flags off. Its automatic AGENTS.md
  refresh is unrelated and must remain outside this commit.

Official references: [server validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)
and [explicit widget rendering](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/).
