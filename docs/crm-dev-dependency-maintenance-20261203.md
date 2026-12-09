# Local development dependency maintenance - 2026-12-03

## Scope

- Worktree: crm-dev-dependency-maintenance-20261203; branch codex/crm-dev-dependency-maintenance-20261203.
- Base: ca1a7ffe782b5674e03d40442896779901d6f56e. Frozen publication candidate a22 was not accessed or changed.
- Read AGENTS.md and installed Next.js CLI/environment documentation.
- Only package-lock.json and these new documentation/audit files are committed.
- No remote project operations, push, deployment, migration or authentication.

## Dependency and compatibility

Official registry: https://registry.npmjs.org. Initial audit: one critical DEV transitive vulnerability, GHSA-ghv9-86vm-4v8m, cross-spawn 7.0.6; production audit zero.
The reported vulnerability concerns Windows batch command injection with untrusted arguments; Linux CI success does not eliminate this Windows-specific risk.

The only lockfile consumer is eslint 9.39.4, range ^7.0.6. Installed eslint/bin/eslint.js invokes cross-spawn for --init (npm) and --mcp (npx); ordinary lint uses the normal CLI path.

Executed npm update cross-spawn --package-lock-only --ignore-scripts --registry=https://registry.npmjs.org.
Although 7.1.0 is the patched threshold, npm selected compatible 7.1.2. Official npm view confirmed 7.1.2, Node >= 8 and the exact integrity in the lockfile.
Only cross-spawn version, resolved URL and integrity changed (three lines replaced). Parsed comparison confirms no other package entry, package count or top-level metadata changed. No overrides, force or audit fix.

## Audit

After update and again after installation: npm audit --json and npm audit --omit=dev --json against the official registry both exit 0, with zero vulnerabilities in every severity.
New sanitized JSON records preserve audit metadata without credentials, environment dumps or machine paths.
Audit metadata reports 451 total dependencies (prod 32, dev 382, optional 87; categories overlap). npm update/ci report 380 audited packages and ci added 379: these command summaries count the current installed/platform selection, not the full lockfile inventory. No unrelated lockfile changes accompanied these differing counts.

## Validation

- Node 24.15.0; npm 11.12.1; Windows.
- npm ci --ignore-scripts --registry=https://registry.npmjs.org: PASS. New ordinary worktree-local node_modules directory, no junction or shared install.
- Lint (local ESLint CLI, equivalent to npm run lint): PASS.
- Typecheck (local tsc --noEmit): PASS.
- Main test suite (Node --test tests/*.test.mjs, explicitly enumerated on Windows): 344 passed, zero failed/skipped.
- CRM local suite (node tests/crm-operational-local.mjs): 397 passed, zero failed. Generated tracked reports restored to their pre-run contents; not included in this maintenance commit.
- Next.js 16.4.6 build --webpack: PASS, exit 0, 35/35 static generation tasks. Not a runtime/browser or remote integration verification.
- Check/build children received only OS process allowlist (PATH, SystemRoot, WINDIR, TEMP, TMP, USERPROFILE, LOCALAPPDATA, APPDATA, ProgramFiles, ProgramFiles(x86), ComSpec, PATHEXT). No local .env files existed except .env.example.
- Build added NEXT_TELEMETRY_DISABLED=1, synthetic public key, Supabase URL http://127.0.0.1:39999, site URL http://127.0.0.1:39998, VERCEL_ENV=preview and the actual maintenance branch reference. No remote credentials or backend configured.
- git diff --check: PASS.
