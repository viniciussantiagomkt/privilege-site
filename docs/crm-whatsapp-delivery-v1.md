# WhatsApp delivery adapter v1 (not live connected)

Local implementation only, based on `1924b8f`. No migration was applied remotely,
no credentials were configured, no provider request/message was made, and nothing
was pushed, deployed or merged. The existing manual wa.me and RecordContact flows
are unchanged. Opening a link, enqueueing, provider acceptance and recording a
contact remain four different operations. No task/contact side effects exist.

## Integration order

1. Review the proposed SQL after the existing CRM foundation/security and
   `20261105172215_crm_quick_service.sql` (and its existing follow-up migrations).
   Dependencies: `clients`, `user_roles`, `brokers`, `auth.users` (including
   `banned_until`; soft deletion checked when `deleted_at` exists), `auth.uid()`, `crm_private`,
   `can_manage_commercial()`, `can_manage_operations()`, `crm_normalize_client_phone()`.
   Applying it requires a separately authorized database change; this is NOT a migration.
2. A trusted DBA provisions `crm_private.whatsapp_bindings` for each approved
   actor/account: actor UUID, alias, individual/institutional scope, registered
   provider phone ID, approval, explicit institutional-role grant, template map.
   No authenticated user or worker can create/update these bindings. Institutional
   commands additionally require the current admin/manager role. The worker
   rechecks current role/disabled status, Auth existence/soft deletion/ban,
   active broker membership for broker/corretor roles, ownership, approval,
   consent and template. Admin/manager roles do not require a broker row.
3. Parent mounts named/default `WhatsAppOutbox` with no props inside existing
   Automacoes and keys it by current user/role. This follow-up changes no parent
   page, navigation, local adapter, SQL, worker or dispatch API.
4. Parent's local adapter implements the RPC contracts below using persistent
   local data, owner authorization, receipts and leases, not fabricated send success.
   An unsupported adapter must return blocked/unavailable, not a zero pending count.
5. A separately authorized production activation may provision server secrets and
   schedule a backend worker call. Nothing in this change creates such a schedule.

## Contracts

### Internal frontend queue (preview-safe, no provider secrets)

The component uses the existing authenticated Supabase client directly:
`supabase.rpc("crm_whatsapp_read")` on mount/manual refresh and
`supabase.rpc("crm_whatsapp_command", {p_request: UUID, p_payload: object})`
only after an explicit consent/enqueue button click. No fetch to Next dispatch,
Graph, a service endpoint, or another provider exists in the component. No manual
bearer handling, service key, provider token or sender provisioning is needed.
The parent's local adapter may implement these same narrow RPCs; an unsupported
or denied RPC must fail closed. This is internal queue authorization, not sending.

Read supplies the actual owner's recent `items`, total `pending_count`, own
client IDs/names and DBA-approved sender/template metadata. The component keeps
only sender alias/scope/templates, ignoring provider phone ID and any incidental
connection flags. No sender binding is self-declared or created by the UI.
The database remains authoritative for role, ownership, consent, sender binding,
template/parameter validation and atomic deduplication. Without approved DBA
bindings there are no selectable senders; no credentials are needed for read.

The persistent label is "Fila interna. Envio externo nao verificado / bloqueado."
Reading the DB never establishes `connected` or outbound configuration. Counts
and item states are DB facts only: RPC error, transport failure or missing/invalid
count clears the snapshot and displays unavailable, never fabricated zero. A
confirmed zero is displayed only when returned by the RPC. No optimistic sent
state is assigned by commands; successful writes trigger an authoritative read.
An unconfirmed command retains its UUID for a deliberate identical retry.

The following command payloads apply to `p_payload` in the frontend RPC contract
and also to the optional, unchanged authenticated HTTP wrapper below.

### Optional dispatch HTTP wrapper (not used by the component)

`GET /api/integrations/whatsapp/dispatch`: CRM session bearer validated with
`getUser`, followed by authenticated `crm_whatsapp_read()`. Returns own recent
100 `items`, total `pending_count`, own nondeleted client IDs/names and approved
sender/template metadata intersected with exact server actor/alias/phone binding.
No recipient phone, consent evidence, provider token or service secret is returned.
`connected` denotes configuration readiness, not a successful remote health check;
there is deliberately no remote probe. `blocked` is true without outbound readiness.
Disabled/missing DB/schema returns 503 and `pending_count:null`, never fake zero.

`POST` with CRM bearer accepts only `{request_id: UUID, payload: object}`.
Internal command payloads:

- Save/revoke consent: `{action:"consent",client_id,alias,granted:boolean,evidence}`.
  Evidence is a 3-300 character internal reference to explicit consent. Do not
  enter unnecessary personal data. Consent is saved separately, never inferred
  from a link click, campaign attribution, previous contact or an enqueue request.
- Explicit enqueue: `{action:"enqueue",client_id,alias,template,language,params}`.
  No recipient number, sender account ID, URL, credential, task or contact field.
  Templates use a DBA-approved map such as `{"appointment":{"pt_BR":1}}`:
  exact template/language allowlist, exact positional body parameter count (0-20),
  text-only values <=500 characters without control characters. No arbitrary
  header/media/button/free-text message payload is supported.

Owner+request UUID serializes receipt deduplication. Same payload replays its
original result; changed payload returns PT409. Authorization precedes replay;
a valid foreign client ID returns 42501, including institutional callers. The
database resolves/normalizes recipient phone from the owner's existing client
using the existing Brazilian-number validation; no new country inference is added.
Consent binds both recipient phone and provider sender phone ID; edits/rebinding
invalidate it. Outbox insert, pending event and command receipt commit atomically.

Worker: `POST` same endpoint, `X-WhatsApp-Worker: true` and a separate strict
`Authorization: Bearer <WHATSAPP_WORKER_BEARER>`. The request body is not a send
instruction and cannot select a recipient or account. One claim per invocation.
Only service_role can execute `crm_whatsapp_claim()` and
`crm_whatsapp_dispatch_allowed(p_id,p_lease)` and
`crm_whatsapp_result(p_id,p_lease,p_state,p_provider_id)`; no direct table mutation
grants. Claim uses `FOR UPDATE SKIP LOCKED`, a random lease and 2-minute deadline.
Result+event commit atomically; identical results replay without another event.
Expired processing rows become unknown on the next worker claim. A worker outage
can leave processing visible until that maintenance step; it never reclaims a send.

The worker revalidates the exact processing ID/lease immediately before calling
the provider. Both checks use the queued owner's identity and current database
records, never a fabricated user JWT, auth session or `auth.uid()` impersonation.
A definite dispatch denial records failed without HTTP; RPC error/transport
ambiguity performs no HTTP and leaves the lease to expire to unknown. Neither
path retries. The database check and external HTTP call are not one transaction:
revocation after the final check cannot retract an already-started provider call.

State machine: pending -> processing -> sent/failed/unknown. Claim-time invalid
authorization/consent/account/template -> failed without an HTTP request. Timeout,
network exception, 408, 5xx, redirect or malformed successful response -> unknown.
Other 4xx -> failed. No automatic retry of any terminal message. A crash after
claim or an unconfirmed result write expires to unknown, never back to pending.
Manual reconciliation must inspect the provider before any deliberate new command.
`sent` means provider accepted a validated wamid, NOT delivered/read or contact
registered. No delivered state or unsigned webhook is implemented. Verified Meta
signature, account mapping, event deduplication and status-order handling remain
required before adding delivery receipts/webhook support.

## Configuration (none activated here)

The optional HTTP API and outbound feature default OFF. Internal authenticated
queue RPCs are independent of these flags and of provider/service credentials;
they are available only after the separately authorized SQL/DBA setup. Preview
can keep its external-API proxy block and omit all service/provider secrets.
`WHATSAPP_API_ENABLED=true` enables the optional HTTP wrapper, not the component.
Outbound separately requires `WHATSAPP_OUTBOUND_ENABLED=true`,
`WHATSAPP_DEPLOYMENT=production`, `NODE_ENV=production`, and absent or production
`VERCEL_ENV`. Preview/staging must never receive production activation settings.
`WHATSAPP_GRAPH_VERSION` must be an explicitly selected supported `vNN.0` version.
`WHATSAPP_SENDERS_JSON` is a server-only array of `{actor,alias,phoneId,token}`;
the exact actor/alias/phoneId must match DBA metadata. The token must belong to
that approved account. The fixed host is `https://graph.facebook.com`; redirects
are forbidden. No client-supplied provider URL exists. No tokens/rates are embedded.

Required separately: real provider-owned registered phone accounts, verified
business/account ownership and app permissions, approved template/language/body
parameters, server-stored provider access tokens, a >=32-character independent
worker bearer, `SUPABASE_SERVICE_ROLE_KEY`, and the existing Supabase URL/public key.
Never put provider/worker/service secrets in NEXT_PUBLIC variables or logs. Tokens
are used only in authorization headers. No raw provider errors are returned.
No official provider compatibility/live account verification was performed here:
all provider HTTP tests are mocks; `v99.0` and synthetic tokens are test-only values.

## Verification

`node --test tests/crm-whatsapp-delivery.test.mjs` runs actual local PGlite tests
for RLS/foreign-ID isolation, institutional restrictions, explicit consent,
atomic receipt/event rollback, dedup/conflict, template/parameter allowlists,
exclusive claims, expired/stale leases, account rebinding and role revocation.
Pure/mock-HTTP tests cover activation guards, Graph host, no credential responses,
ambiguous outcomes, worker auth, authenticated GET/POST and binding mismatch.
Component harness tests assert read-RPC-only mounting, explicit consent/enqueue
RPC commands, truthful state/count labels, unavailable rather than fake zero on
RPC failure, preserved request UUID after an ambiguous backend response, and zero
Graph/Next API/service fetches. No getSession or bearer mock is provided to the UI.
No test needs a provider, remote database, browser or production personal data.

Correction from `c3e2379`: 30 WhatsApp tests, including queued-then-banned,
disabled, inactive/missing broker, soft-deleted Auth user and changed-role cases
at both claim and dispatch, plus an active-broker/expired-ban positive send.
All SQL execution is local PGlite and all provider calls are mocked.
Historical migration SQL and the existing 15 units are unchanged.

Correction verification: full `npm test` passed 437 tests; focused WhatsApp
passed 30 tests; `npm run lint`, `npm run typecheck`, and `git diff --check`
passed. The initial full run exposed the historical Auth fixture's missing
`deleted_at`; the actor predicate now uses the optional row JSON field, keeping
that historical schema unchanged while rejecting soft-deleted modern users.

Delivery checks also include existing campaign/manual-WhatsApp regressions;
repository-wide `npm run lint`, `npm run typecheck`, and `git diff --check`.
Browser/visual checks, a production build, full unrelated test suite and real
provider/webhook interoperability were not performed. Parent integration remains
parent-owned; no parent files were changed by this follow-up.
