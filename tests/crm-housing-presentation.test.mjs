import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createLocalCommerce } from "../scripts/crm-local-commerce.mjs";
import { demoData, DEMO_PROFILES } from "./fixtures/operational-demo-data.mjs";

test("combined adapter publishes only the minimal housing capability and enforces revocation", async () => {
  const db = await createLocalCommerce({ memory: true, data: demoData(), profiles: DEMO_PROFILES });
  const a = DEMO_PROFILES[0];
  try {
    const saved = await db.rpc(a, "crm_housing_save", { p_client: 1, p_property: 1, p_revision: 0, p_request: randomUUID(), p_input: {
      property_value: "580000", family_income: "15000", downpayment: "100000", fgts: "0", subsidy: "0", rate: "10", rate_period: "annual_effective", months: 360, system: "SAC", assumptions: "housing-v1",
    } });
    const share = await db.rpc(a, "crm_housing_share", { p_client: 1, p_revision: saved.revision, p_opt_in: true, p_hours: 1 });
    const result = await db.publicRpc("crm_housing_public", { p_token: share.token });
    assert.equal(result.principal, 48000000);
    for (const key of ["input", "family_income", "client_id", "property_id", "owner_id", "commitment_percent", "schedule", "name", "phone"]) assert.equal(key in result, false);
    await assert.rejects(db.publicRpc("crm_housing_read", { p_client: 1 }), { code: "PGRST202" });
    await assert.rejects(db.publicRpc("crm_housing_public", { p_token: "invalid" }), { code: "42501" });
    await db.rpc(a, "crm_housing_revoke", { p_client: 1, p_revision: saved.revision });
    await assert.rejects(db.publicRpc("crm_housing_public", { p_token: share.token }), { code: "42501" });
  } finally { await db.close(); }
});
test("housing presentation uses fragments and private no-store, no-referrer, telemetry-blocking headers", () => {
  const source = readFileSync("components/HousingPresentation.tsx", "utf8");
  assert.match(source, /window\.location\.hash/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|console\.|searchParams|housingRead\(/);
  const environment = { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:3282" };
  for (const key of ["VERCEL", "VERCEL_ENV", "VERCEL_GIT_COMMIT_REF"]) delete environment[key];
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", "const c=(await import('./next.config.ts')).default; console.log(JSON.stringify(await c.headers()))"], { env: environment, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const rule = JSON.parse(run.stdout).find(r => r.source === "/simulacao");
  const headers = Object.fromEntries(rule.headers.map(h => [h.key, h.value]));
  assert.match(headers["Cache-Control"], /no-store/);
  assert.equal(headers["Referrer-Policy"], "no-referrer");
  assert.match(headers["X-Robots-Tag"], /noindex/);
  assert.match(headers["Content-Security-Policy"], /connect-src 'self' http:\/\/127.0.0.1:3282;/);
  assert.ok(!headers["Content-Security-Policy"].includes("google") && !headers["Content-Security-Policy"].includes("clarity"));
});
