# Authorized partnerships v1 (local proposal)

Base: `66e8ae2`. Scope: new partnership SQL, component, helper, tests and this document only. Navigation, routes, parent models and deployment are deliberately not changed. No remote SQL, active migration-chain edit, server, push or deployment.

## Integration contract

Mount the named export `Partnerships` from `components/crm/Partnerships.tsx` inside the existing AdminGuard/Workspace/Shell. It uses the existing Workspace identity/role, queries only Supabase RPCs, and remounts private state on identity, role or session availability changes. No `.from(newtable)`, alternative session provider, external messages or browser persistence.

All RPCs return JSONB. Public signatures:

| RPC | Parameters | Result |
| --- | --- | --- |
| `crm_partnership_list` | none | Up to 200 participant agreements with current `conditions` |
| `crm_partnership_options` | none | `{brokers:[{id,name}],properties:[{id,title}]}`, each limited to 200 |
| `crm_partnership_history` | `p_id uuid` | `{versions:[],events:[]}` for participants; all retained versions/events |
| `crm_partnership_share` | `p_id uuid` | Current curated property snapshot; never raw property rows |
| `crm_partnership_review_queue` | none | Up to 200 pending financial versions: agreement ID, revision, version, terms, percentage, reason only |
| `crm_partnership_change` | below | Agreement row after a successful action, or original receipt on identical retry |

```sql
crm_partnership_change(
 p_id uuid,
 p_action text,
 p_expected_revision integer,
 p_request_id uuid,
 p_property_id bigint default null,
 p_partner_id uuid default null,
 p_terms text default null,
 p_percentage numeric default null,
 p_reason text default null
)
```

Use parameter binding, never interpolate caller-provided SQL identifiers. The client sends all optional parameters explicitly as NULL when absent. `p_id` and `p_request_id` are caller-generated UUIDs; keep the request UUID for an identical retry. Actions are `invite`, `approve`, `accept`, `revise`, `review`, `revoke`. Invite starts with expected revision 0. Subsequent actions use the latest revision, not the conditions version. `invite` requires property/partner/terms/reason; `revise` requires terms/reason and cannot change participants/property. Other actions accept no condition fields.

Explicit business revision, receipt-payload, duplicate-consent and revoked-transition conflicts use **PT409**, not native 40001. Genuine PostgreSQL serialization errors are not caught/reclassified. The client performs no automatic retry and never silently falls back when an RPC/table is missing. Permission denials use 42501; malformed conditions use 22023. The SQL enforces uniqueness of an open agreement per property/owner/partner pair.

## Schema and authorization

Only `supabase/proposed/crm_partnerships_v1.sql` is proposed. It creates:

- `crm_partnerships(id uuid PK, owner_id uuid, partner_id uuid, property_id bigint, status text, revision integer, version integer, created_at timestamptz)`. Status is `pending`, `active` or `revoked`.
- `crm_partnership_versions(partnership_id,version PK,author_id,terms,reason,partner_percentage numeric(5,2) NULL,created_at)`. Terms and reason are bounded to 2000/500 characters. Conditions are immutable.
- `crm_partnership_events(id bigint identity PK,partnership_id,version,revision,actor_id,action,request_id,request jsonb,result jsonb,created_at)`. Unique actor/request and agreement/revision receipts; append-only trigger rejects UPDATE/DELETE.

All new tables have RLS and authenticated SELECT-only grants; participant checks reuse the real `crm_private.eligible_broker`. No new direct writes, TRUNCATE or sequence privileges. No existing property/client policies, grants, rows, ownership, media or helpers are changed. Management cannot SELECT participant history/tables or client portfolios through this feature. Its explicit financial queue and review action expose agreement conditions only.

Prerequisites are the existing `properties`, `brokers`, `auth.users`, `crm_private.eligible_broker`, `public.can_manage_operations`, `auth.uid`, `anon`, `authenticated`, and existing private schema. SECURITY DEFINER RPCs have explicit actor checks, schema-qualified references, empty search_path, explicit EXECUTE ACLs, statement timeouts and mutation/share lock timeouts. Proposal execution is transactional with 5s lock/30s statement limits. It is intentionally not rerunnable against an installed schema; reconcile drift before any separately authorized installation.

## Consent and effective versions

The bounded captor definition is **both property.owner_id and property.broker_id equal the session actor**. Delegated/ambiguous records are rejected until an explicit captor model is approved. Both participants must remain active eligible brokers. Property eligibility requires no deletion, status `ativo`, workflow `publicado`, and presentation enabled. Public-site publication and global shareability flags are neither necessary nor sufficient for this individual agreement.

Creating an invitation is not owner approval. Only the owner can `approve`, and only the partner can `accept`; neither action substitutes for the other. Conditions without percentage require both. Any explicitly entered percentage, including zero, additionally requires independent admin/manager `review`; a participant cannot self-review even after changing to a management role. Without an eligible reviewer the financial version stays pending and cannot share. Blank percentage means NULL, never a default split. Percentage is the partner's negotiated percentage metadata, not a calculated payment or implicit owner/platform percentage.

Either participant may propose a new version. Every revision suspends sharing, preserves the prior immutable conditions/events, and requires fresh bilateral consent and any required financial review. The last action completing consent makes that version effective at its event timestamp. There is no retroactive alteration of previous versions, existing commissions, payments or sales. This slice creates no monetary obligation, payment, financial ledger or business link; consumers must pin `(partnership_id,version)` rather than assume latest conditions apply to an old transaction.

Either participant can revoke. Subsequent share RPCs fail; history remains available to currently eligible participants. Share reads lock the agreement against concurrent revocation and recheck current participant/property eligibility. New terms or an old idempotency receipt cannot reopen a revoked agreement. Bytes already legitimately displayed cannot be recalled; the UI clears snapshots on refresh, mutations, selection/session changes and errors, and does not cache them in browser storage.

The only property payload is `{title,location,type,price,characteristics:{bedrooms,bathrooms,garage,area}}`. No raw row, description, client/proprietor contact, private address, coordinates, media, token, storage path or presentation URL is returned. As with all permitted free-text fields, the source title/location must be governed as public-facing descriptive fields rather than populated with private contacts.

## Verification

Run from this worktree:

```text
node --test tests/crm-partnership-client.test.mjs tests/crm-partnership-db.test.mjs tests/crm-partnership-full-schema.test.mjs
node node_modules/eslint/bin/eslint.js components/crm/Partnerships.tsx lib/crm/partnerships.ts tests/crm-partnership*.test.mjs
node node_modules/typescript/bin/tsc --noEmit --incremental false
```

20 focused tests passed, including subtests. Lint and repository-wide TypeScript passed. The full-schema test loads the complete sanitized historical fixture and every actual post-20261019 migration through `20261125140440`, then this proposal. The fixture's `auth.uid`/claims adapter and local synthetic profiles are not live Supabase Auth. A NOLOGIN `service_role` exists solely because historical Ads ACLs require the role; all new flow RPCs execute as `authenticated`, never service_role.

The isolated DB suite reads actual catalog table definitions and actual eligibility/role helper bodies, with synthetic role/property/client fixtures. Strict permission assertions require SQLSTATE 42501, never accept validation errors as authorization evidence. Covered: owner/partner/third party/management/disabled/anon, delegated and foreign property IDs, foreign agreement IDs, direct writes/TRUNCATE, bilateral consent in both orders, version races/stale revisions, exact idempotency, review/self-review, zero/optional/invalid percentages, immutable history, eligibility changes and revocation.

The full-schema test uses an actual on-disk PGlite database, closes/reopens it twice, and verifies agreement/history/revocation persistence without changing property ownership or generated codes. It exercises the real RPC consent/revision/review/revocation path under authenticated PostgreSQL roles. Temporary synthetic databases are removed after testing. Default partnership tests are pure SQL/TypeScript: no browser, renderer or server. Parent owns all real-application UI interaction through cua_repl. An earlier experimental browser-driven test was removed at the user's direction and is not an accepted browser/UI verification result.

Not claimed: browser/UI acceptance, responsive/keyboard/visual verification, live JWT/PostgREST HTTP retry behavior, remote RLS deployment, real demo-login integration, parent navigation, Realtime, Storage, financial settlement or production acceptance. Parent's durable local adapter can discover all exact RPC names/types above through pg_catalog. Seed A/B as real local synthetic identities and ensure eligible property IDs have identical owner/broker IDs; do not depend on DEMO property codes. Installation, remote testing and publication require separate authorization.

## Rollback and review

Before any future installation, review the proposed captor restriction, financial review rule and nonretroactive effective-version rule with the product owner; reconcile the target schema and advisors. Back up and authorize separately. A failed proposal transaction rolls back its own DDL. After use, prefer disabling RPC EXECUTE grants to deleting agreements/history; do not drop populated history or replay historical migrations. This local work does not authorize any remote action.

References checked for implementation: [Supabase database functions](https://supabase.com/docs/guides/database/functions), [Supabase changelog](https://supabase.com/changelog.md), installed Next `use-client` documentation, roadmap section 7 and stage 08, actual historical schema and authorization helpers.
