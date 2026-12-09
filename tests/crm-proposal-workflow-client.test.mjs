import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync("lib/crm/proposal-workflow.ts", "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const api = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);

test("backend missing fails closed; PT409 is surfaced without automatic retry", async () => {
  for (const code of ["PGRST202", "42883", "PT409", "42501"]) {
    let calls = 0;
    const client = { rpc() { calls++; return Promise.resolve({ data: null, error: { code, message: "fixture" } }); } };
    await assert.rejects(() => api.loadProposalWorkflow(client), e => e instanceof api.ProposalWorkflowError && e.code === code);
    assert.equal(calls, 1);
  }
  await assert.rejects(() => api.loadProposalWorkflow({ rpc: async () => ({ data: {}, error: null }) }), /incompativel/);
});

test("client save/status send exact RPC contracts, decimal string and revision", async () => {
  const calls = [];
  const client = { rpc: async (name, args) => { calls.push({ name, args }); return { data: { id: 7 }, error: null }; } };
  const request = crypto.randomUUID();
  await api.saveProposalWorkflow(client, "proposal", null, 0, request, { value: api.proposalBudget("125000.25") });
  await api.saveProposalWorkflow(client, "negotiation", 8, 2, request, { notes: "Revisao" });
  await api.statusProposalWorkflow(client, "proposal", 7, 3, request, "enviada");
  assert.deepEqual(calls, [
    { name: "crm_save_proposal", args: { p_id: null, p_expected_revision: 0, p_request_id: request, p_payload: { value: "125000.25" } } },
    { name: "crm_save_negotiation", args: { p_id: 8, p_expected_revision: 2, p_request_id: request, p_payload: { notes: "Revisao" } } },
    { name: "crm_proposal_workflow_status", args: { p_kind: "proposal", p_id: 7, p_expected_revision: 3, p_request_id: request, p_status: "enviada" } },
  ]);
});

test("request IDs persist for identical retries and change for edited content", () => {
  const first = api.workflowRequest(null, { value: "1.25" });
  assert.equal(api.workflowRequest(first, { value: "1.25" }), first);
  assert.notEqual(api.workflowRequest(first, { value: "1.26" }).id, first.id);
  for (const value of ["0", "-1", "1.001", "NaN", "Infinity", "1e5", "1000000000000", "1,25"]) assert.throws(() => api.proposalBudget(value));
});

test("UI uses RPC-only writes and retains named component, deep links, truncation and conflict blocking", () => {
  const ui = readFileSync("components/crm/ProposalWorkflow.tsx", "utf8");
  assert.match(ui, /export function ProposalWorkflow/);
  assert.doesNotMatch(ui, /\.from\(/);
  assert.doesNotMatch(ui, /ctx\.data\./);
  assert.match(ui, /p_enabled: enabled/);
  assert.match(ui, /e\.code === "PT409"/);
  assert.match(ui, /proposalId: intentId\("proposal"\), negotiationId: intentId\("negotiation"\)/);
  assert.match(ui, /c\.truncated/);
  assert.match(ui, /key=\{`\$\{ctx\.userId\}:\$\{ctx\.role\}`\}/);
});
