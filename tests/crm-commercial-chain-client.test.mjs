import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = readFileSync("lib/crm/commercial-chain.ts", "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const api = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
test("chain RPC exact references, revisions, reasons and idempotency contract", async () => {
  const calls = [];
  const client = { rpc: async (name, args) => { calls.push({ name, args }); return { data: { revision: 2 }, error: null }; } };
  const payload = { action: "link", proposal_id: 7, lead_id: 11, sale_id: 9, negotiation_id: 3,
    expected_revision: 1, proposal_revision: 4, sale_revision: 2, negotiation_revision: 5, reason: "Verificado" };
  const request = api.chainRequest(null, payload);
  assert.equal(api.chainRequest(request, payload), request);
  assert.notEqual(api.chainRequest(request, { ...payload, reason: "Novo motivo" }).id, request.id);
  await api.commandCommercialChain(client, request.id, payload);
  assert.deepEqual(calls, [{ name: "crm_commercial_chain_command", args: { p_request_id: request.id, p_payload: payload } }]);
});
test("missing SQL, denied auth and business conflicts fail closed, no automatic retries", async () => {
  for (const code of ["PGRST202", "42883", "42501", "PT409"]) {
    let calls = 0;
    await assert.rejects(() => api.loadCommercialChain({ rpc: async () => { calls++; return { data: null, error: { code, message: "STALE_SALE" } }; } }), e => e.code === code);
    assert.equal(calls, 1);
  }
  for (const data of [null, {}, { owner_id: "a", proposals: [] }]) await assert.rejects(() => api.loadCommercialChain({ rpc: async () => ({ data, error: null }) }));
});
test("bounded response schema and numeric financial evidence, never mock ROI", async () => {
  const data = { owner_id: "a", chain: null, financial: { confirmed_linked_sales: 0, cost_status: "missing", roi: null }, coverage: {} };
  for (const key of ["proposals", "leads", "sales", "negotiations", "events"]) { data[key] = []; data.coverage[key] = { loaded: 0, total: 0, truncated: false }; }
  const calls = [];
  const client = { rpc: async (name, args) => { calls.push({ name, args }); return { data, error: null }; } };
  assert.deepEqual(await api.loadCommercialChain(client, 7), data);
  assert.deepEqual(calls[0], { name: "crm_commercial_chain_load", args: { p_proposal_id: 7 } });
  data.coverage.leads.truncated = true;
  await assert.rejects(() => api.loadCommercialChain(client), /incompativel/);
  data.coverage.leads.truncated = false; data.financial.roi = 20;
  await assert.rejects(() => api.loadCommercialChain(client), /incompativel/);
});
test("no-props named UI uses only RPCs, resets identity and blocks stale/denied state", () => {
  const ui = readFileSync("components/crm/CommercialChain.tsx", "utf8");
  assert.match(ui, /export function CommercialChain\(\)/);
  assert.match(ui, /key=\{`\$\{userId\}:\$\{role\}`\}/);
  assert.doesNotMatch(ui, /\.from\(|ctx\.data|setInterval/);
  assert.match(ui, /e\.code === "PT409"\) setConflict\(true\)/);
  assert.match(ui, /e\.code === "42501"\) setData\(null\)/);
  assert.match(ui, /next\.owner_id !== ownerId/);
  assert.match(ui, /seq !== generation\.current/);
  assert.match(ui, /chainRequest\(pending\.current, body\)/);
  assert.match(ui, /maxLength=\{500\}/);
  assert.match(ui, /Antes: lead/); assert.match(ui, /Depois: lead/);
});
