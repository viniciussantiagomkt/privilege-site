# Housing simulator candidate: integration and verification

Date: 2026-12-07. Implementation: `40b0304`, based on `1924b8f`.
This follow-up adds only tests and this document. Parent owns UI/navigation,
local adapter, and the shared public page. No remote database, deployment,
credentials, push, merge, or active/historical migration changes.

## Files and ownership

- `lib/crm/housing-simulator.ts`: calculator, typed RPC wrappers and presentation type.
- `components/crm/HousingSimulator.tsx`: named export `HousingSimulator`, no props.
- `supabase/proposed/crm_housing_simulations_v1.sql`: proposed SQL, not remotely applied.
- `tests/crm-housing-simulator.test.mjs`: durable regression suite, included by existing `npm test` glob.

Parent mounts `<HousingSimulator />` under the existing authenticated Workspace
in fechamento. Workspace must load existing `clients` and `properties` with
their error states. Do not introduce parallel clients/properties/financial
entities. Missing RPCs leave saving blocked, not a localStorage or mock success.
Identity/role changes remount private state. This module does not complete a
closing milestone or mark bank analysis approved.

## SQL load order

Minimal proposed dependency: `crm_closing_cases_v1.sql` before
`crm_housing_simulations_v1.sql`; the immutable trigger helper comes from closing
cases. Milestones are not a prerequisite. Apply neither file remotely without
separate authorization/review.

The local regression uses the actual sanitized
`tests/fixtures/crm-schema-20261019.sql`, whose migration ledger covers the first
11 repository migrations, then executes the remaining 14 actual migration files
in sorted order. It asserts all 25 IDs match the repository lineage. This is
not a claim that the first 11 files were replayed over their own snapshot.
The fixture supplies synthetic Auth/Storage platform surfaces, not real Supabase
sessions. Application authorization helpers are loaded from actual SQL, not
replaced by permissive stubs. A local `service_role` role is created only to
satisfy grants in historical migrations; it is not used to call simulator RPCs.

For the integrated candidate smoke test, proposed files load in this order:

1. `crm_partnerships_v1.sql`
2. `crm_closing_cases_v1.sql`
3. `crm_sale_commissions_v1.sql`
4. `crm_proposal_workflow_v1.sql`
5. `crm_sale_commissions_partnership_bridge_v1.sql`
6. `crm_commercial_module_links_v1.sql`
7. `crm_closing_milestones_v1.sql`
8. `crm_commercial_chain_v1.sql`
9. `crm_visit_outcomes_v1.sql`
10. `crm_housing_simulations_v1.sql`

## Internal RPC contract

Parent adds these exact functions to the local adapter RPC allowlist. Public
table CRUD stays forbidden. All arguments are named as shown:

```text
crm_housing_read(p_client bigint, p_before integer default null)
crm_housing_save(p_client bigint, p_property bigint, p_revision integer,
                 p_input jsonb, p_request uuid)
crm_housing_share(p_client bigint, p_revision integer,
                  p_opt_in boolean, p_hours integer)
crm_housing_revoke(p_client bigint, p_revision integer)
crm_housing_public(p_token text)
```

Only `crm_housing_public` permits `anon`; other RPCs require `authenticated`
and current commercial authorization. Manager/admin never gain another owner's
client history. Clients must be current, unarchived and owned by the caller;
properties must be current, unarchived and owned/assigned to the caller.
Read filters out versions from former owners and now-unauthorized properties.
The returned `revision` is the latest per-client stream cursor even if some
versions are not visible; do not infer visible-history count from that cursor.

`read` returns `{ revision, history }`, at most 20 snapshots descending by
revision. Request older pages with `p_before = lastLoaded.revision`, not the
last filtered/displayed row. Each snapshot contains `revision`, `created_at`,
`property_id`, `input`, and `result`.

`save` expects the latest stream revision (initially zero), returns the new
snapshot and appends exactly once. Preserve the same UUID and unchanged payload
after a transport failure. Exact replay returns the original snapshot even if
later versions exist. A reused key with another payload or stale expected
revision raises `PT409`. Foreign valid references raise `42501`, including
before replay. Other input violations raise `22023`. Do not map a database
serialization failure (`40001`) to a successful save or business conflict.

`p_input` contains exactly these fields:

```json
{
  "property_value": "200000.01",
  "family_income": "10000.00",
  "downpayment": "40000",
  "fgts": "10000",
  "subsidy": "0",
  "rate": "10",
  "rate_period": "annual_effective",
  "months": 360,
  "system": "PRICE",
  "assumptions": "housing-v1"
}
```

These are synthetic test inputs, not bank rates or recommendations. Monetary
inputs are BRL decimal strings with at most two decimal places, comma or dot
accepted and no thousands separator. Each amount is capped at BRL
10,000,000,000.00; property value and income must be positive. Combined
downpayment/FGTS/subsidy cannot exceed property value. Subsidy `null` or omitted
means unknown and blocks calculation/persistence. Explicit `"0"` is known zero;
the UI requires broker confirmation and never estimates subsidy automatically.

`rate` is a percentage string, not a fraction. Accepted periods are `monthly`
(0..5%) and `annual_effective` (0..100%), with up to two decimal places.
Term is an integer 1..600 months; system is `SAC` or `PRICE`. The wrapper
`housingSave` injects `assumptions: "housing-v1"`. SQL rejects extra fields,
including client schedules/results, and independently recomputes every output.

## Calculation assumptions

Money in `result` and schedule rows is integer BRL cents. Monthly rate is a
decimal fraction string at 12 places. Effective annual conversion is
`(1 + annualPercent/100)^(1/12) - 1`, never annual percent divided by 12.
After conversion the monthly fraction is rounded to 12 places.

SAC rounds cumulative amortization to cents and distributes residual cents.
Price uses the ordinary annuity formula with integer/rational powers after rate
quantization. Interest is rounded half-up on each opening balance. The final
installment settles the remaining principal. At zero rate both systems distribute
principal without interest. Maximum income commitment is maximum simulated
installment divided by the informed income, expressed as percent; there is no
approval threshold or eligibility decision.

SQL is authoritative. The regression tolerance is at most one cent per monetary
field per schedule row for independent JS/numeric implementations; this is not
permission to submit a client schedule or accept a mismatching saved result.
Amortization/principal reconciliation and final zero balances are exact.

Methodology references consulted for the implementation:
[BCB fixed-installment methodology](https://www3.bcb.gov.br/CALCIDADAO/publico/exibirMetodologiaFinanciamentoPrestacoesFixas.do?method=exibirMetodologiaFinanciamentoPrestacoesFixas)
and [CAIXA indexers and amortization](https://www.caixa.gov.br/Downloads/habitacao-documentos-gerais/passos_indexadores_amortizacao.pdf).
The cent-rounding and rate-quantization rules above are this internal estimator's
explicit implementation policy, not a claim of exact bank-contract replication.
Every view must retain the estimation disclaimer: not CET, financial advice or
credit approval; excludes insurance, fees, taxes and indexers. FGTS/subsidy are
user-informed assumptions without eligibility verification. No external bank calls.

## Public presentation contract for parent

`housingShare(client, clientId, revision, true, hours)` requires explicit broker
opt-in and an integer validity of 1..168 hours. It returns only
`{ token, expires_at }`; the token is not a URL. The parent must compose its own
coordinated public-page URL. Two random UUIDs form a 64-character lowercase hex
bearer token (244 random bits); only its SHA-256 hash is stored.

The public page calls `housingPublicRead(anonClient, token)`, which invokes
`crm_housing_public({ p_token: token })`. It must consume only this allowlisted
`HousingPresentation` projection, never `housingRead`, internal history, or a
query carrying the client/property ID:

```ts
{
  version: string;       // currently "housing-v1"
  notice: string;        // always show the estimation disclaimer
  principal: number;    // integer BRL cents
  monthly_rate: string; // fraction, e.g. "0.007974140429", NOT percent
  months: number;
  system: string;       // SAC or PRICE
  first: number;        // first installment, integer BRL cents
  last: number;         // final installment, integer BRL cents
  total_paid: number;   // principal + simulated interest, integer BRL cents
}
```

There is no public name, income, commitment percentage, client/property/owner ID,
address, full input, or internal schedule. Do not enrich the projection with
private lookups, page titles, social metadata or account context. Render money
by cents-aware formatting; multiply `Number(monthly_rate)` by 100 only for a
percentage label. Printing must use this same minimized projection.

`housingRevoke(client, clientId, revision)` returns `true` and revokes every
currently issued capability for that version; repeating it is safe. A later
explicit opt-in can issue a new capability. Invalid, expired, revoked,
transferred/archived-reference, disabled/inactive/banned-owner cases fail closed
with the same `42501` presentation-unavailable response. No expiry date is
returned by the public projection. Revocation prevents future authorized reads;
it cannot recall a printout, downloaded summary or previously displayed content.

Parent route requirements before publishing:

- Prefer a URL fragment for the token, followed by a client-side RPC body, so
  the secret is absent from ordinary URL/access/referrer logs. Do not store it
  in localStorage, analytics events, error reports, screenshots or social previews.
- Use anonymous/publishable access, never a service-role credential in the page.
- Use `Cache-Control: no-store` for presentation HTML/API responses, no shared
  cached payloads, `Referrer-Policy: no-referrer`, and no indexing/telemetry.
- Add rate limiting to the coordinated public surface; do not bypass SQL checks
  with a cached lookup. Revalidate on page load/refresh and hide stale content
  when a subsequent read fails. Do not distinguish unknown/revoked/expired tokens.
- Test the route's no-store/logging/headers and real end-to-end revocation once
  parent wires it. The estimator commit does not supply or certify that route.

## Reproducible validation

From the repository root with existing dependencies (no install through the
node_modules junction):

```powershell
node --test tests/crm-housing-simulator.test.mjs
npm test
npx tsc --noEmit --incremental false
npx eslint tests/crm-housing-simulator.test.mjs
```

The focused suite exercises calculator golden cases, zero and half-cent values,
maximum amounts/terms, annual compounding, all 10,001 supported annual rates,
SAC/Price JS/SQL parity, input rejection and rollback, immutable histories,
pagination, full valid foreign-reference A/B/manager/admin isolation, replay/CAS,
RLS/ACL, opt-in, expiry, revocation and public privacy. It saves 41 versions for
A plus one for each other profile, closes/reopens the disk database and rechecks
history, replay and a live public capability. Its unique temporary DB directory
is removed only after close and an explicit resolved-path boundary check.

UI tests use a synthetic hook harness/static rendering to verify identity
boundaries, missing persistence, private pickers, independent comparison slots
and late-response cleanup. They are not browser layout or integrated route tests.
PGlite commands are serialized: this proves CAS rejection, not concurrent-session
PostgreSQL lock behavior. Real Supabase Auth/PostgREST, route caching, browser
printing/mobile layout, and external banking are outside this local verification.

Focused result at this follow-up: 11 tests/subtests passed; 25-migration lineage,
41 A versions, 146 expected exact-SQLSTATE negative assertions, disk reopen.
Full repository suite: 388/388 passed. TypeScript (`--incremental false`) and
targeted ESLint for the new test passed with no warnings. Browser/public-route
verification remains with parent integration as described above.
