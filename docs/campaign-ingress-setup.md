# Owner ingress setup

Standalone `components/crm/CampaignIngressSetup.tsx`. No Campaigns, Financials,
Workspace, adapter, SQL, credentials UI or runtime activation changes. AGENTS.md
is unrelated and excluded from this commit. Parent's integrated candidate is not
reset/rebased by this work; cherry-pick only this new UI commit.

## Parent integration

Mount inside the campaign detail/editor or owner configuration surface, within the
existing Workspace provider. Do not wrap it in another floating Panel/card.

```tsx
import { CampaignIngressSetup } from "./CampaignIngressSetup";

<CampaignIngressSetup
  campaign={campaign}
  landingOrigin={approvedCanonicalLandingOrigin}
/>
```

Origin is the exact configured HTTPS origin without trailing slash, matching the
server's `CAMPAIGN_LANDING_ORIGIN`; it is not inferred from the current preview URL.
No public endpoint/secret configuration is editable here. Do not mount with a
service client: the component uses existing authenticated `supabase.rpc`.
Only the campaign owner sees controls; operations role alone never grants another
owner's personal or company binding access. Database authorization remains final.

- Meta native-form lead campaigns: numeric page/form metadata, explicit disabled-
  by-default enabled/follow-up checkboxes; fixed campaign-derived distribution mode;
  calls existing `crm_bind_meta_leads`. No Meta read RPC currently exists. Inputs
  intentionally do not invent saved values/status; success confirms only the last
  write. For an existing page/form, resubmit those IDs with enabled unchecked to
  disable, subject to existing RPC's active-campaign requirement. Pausing a campaign
  already makes ingress fail closed. Metadata writes do not activate external flags.
- Site lead campaigns: browser `crypto.getRandomValues` generates 32 random bytes;
  browser `crypto.subtle.digest("SHA-256")` hashes the 64-hex-character token.
  `crm_create_landing_binding` receives only the hash, expiry (1-90 days), campaign
  ID, exact configured mode and explicit opt-in follow-up. URL appears only after
  UUID confirmation. No localStorage, cookies, logs, provider calls or token DB save.
- Landing list is actual `crm_list_landing_bindings` metadata, not optimistic/fake
  rows. Explicit loading/error/empty states; invalid or cross-campaign records fail
  closed. Existing bindings remain listed/revocable when campaign pauses or changes
  channel. Refresh errors never masquerade as an empty successful list.
- Copy is limited to the newly created in-memory URL. Lost/hidden/reloaded URLs
  cannot be reconstructed from hashes; create another binding and revoke the old
  one. Revocation uses confirmation and `crm_revoke_landing_binding`, then reloads
  persistent metadata and removes that URL. Duplicate mutations are locked; owner/
  campaign configuration changes remount and discard sensitive transient state.

Required SQL: existing Meta proposal, then landing proposal and their documented
dependencies. No additional SQL or grants. Parent local adapter must implement
the same four RPC names/signatures (or surface unavailable errors), never fake
successful links/status. Browser helper does not import the server token helper
or `node:crypto`. Runtime/preview approval flags and root analytics exclusion
remain external activation blockers in `campaign-landing-capture.md`.

## Verification

`node --test tests/campaign-ingress-setup.test.mjs`: browser Web Crypto with mocked
owner RPCs; real component SSR and handler execution with isolated hook state.
Checks hash-only transport, unique token generation, fail-closed owner/record gates,
fixed metadata RPC payload, default opt-ins, create/copy/revoke, duplicate-submit
lock, and list errors. No hosted DB/provider/browser requests. Existing ingress
PGlite tests remain the database authorization/transaction evidence, not these UI
tests. TypeScript and targeted ESLint also run. Parent performs browser integration
against its newly installed candidate; no shared Campaigns files were edited here.
