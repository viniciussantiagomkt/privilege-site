import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
const require = createRequire(import.meta.url);
function compile(file, deps = {}) {
  const m = new Module(file);
  m.require = name => Object.hasOwn(deps, name) ? deps[name] : require(name);
  m._compile(ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, file);
  return m.exports;
}
const api = compile("lib/crm/commercial-chain.ts");
function fixture() {
  return { owner_id: "a", proposals: [{ id: 1, client_id: 2, property_id: 3, status: "aceita", workflow_revision: 4, workflow_archived_at: null }],
    leads: [{ id: 11, name: "Synthetic <lead>" }], sales: [{ id: 9, client_id: 2, property_id: 3, revision: 2 }],
    negotiations: [{ id: 5, proposal_id: 1, workflow_revision: 6, workflow_archived_at: null }],
    chain: null, events: [], coverage: { leads: { loaded: 1, total: 101, truncated: true } },
    financial: { confirmed_linked_sales: 0, cost_status: "missing", roi: null } };
}
function harness({ data = fixture(), command = async () => ({}), load = async () => data } = {}) {
  let cursor = 0, refCursor = 0;
  const slots = [data, "1", "11", "9", "5", "Origem verificada", "", false, false, false];
  const refs = [], effects = [];
  const { CommercialChain } = compile("components/crm/CommercialChain.tsx", {
    react: { ...React, useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], v => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }]; },
      useRef(initial) { const i = refCursor++; return refs[i] ??= { current: initial }; },
      useEffect: effect => effects.push(effect), useCallback: f => f },
    "./Workspace": { useWorkspace: () => ({ userId: "a", role: "broker" }) },
    "@/lib/supabase": { supabase: {} },
    "@/lib/crm/commercial-chain": { ...api, loadCommercialChain: load, commandCommercialChain: command },
  });
  function tree() { cursor = 0; refCursor = 0; const outer = CommercialChain(); return outer.type(outer.props); }
  return { slots, refs, effects, tree, html: () => renderToStaticMarkup(tree()) };
}
function find(node, predicate) {
  if (!React.isValidElement(node)) return;
  if (predicate(node)) return node;
  for (const c of React.Children.toArray(node.props.children)) { const found = find(c, predicate); if (found) return found; }
}
const button = (h, text) => find(h.tree(), n => n.type === "button" && React.Children.toArray(n.props.children).includes(text));
test("real component renders bounded own options, escaped labels, unlinked warning and no ROI", () => {
  const h = harness(); const html = h.html();
  assert.match(html, /Synthetic &lt;lead&gt;/); assert.match(html, /Selecao parcial/);
  assert.match(html, /Proposta sem origem/); assert.match(html, /ROI indisponivel/);
  assert.equal(button(h, "Desvincular").props.disabled, true);
  assert.equal(button(h, "Vincular").props.disabled, false);
  h.slots[0] = null; h.slots[8] = true;
  assert.doesNotMatch(h.html(), /Vendas confirmadas|<select|<textarea/);
});
test("link passes exact real IDs and retains retry ID after transport failure", async () => {
  const calls = [];
  const h = harness({ command: async (...args) => { calls.push(args); throw new Error("Transport failure"); } });
  await button(h, "Vincular").props.onClick();
  await button(h, "Vincular").props.onClick();
  assert.equal(calls.length, 2); assert.equal(calls[0][1], calls[1][1]);
  assert.deepEqual(calls[0][2], { action: "link", proposal_id: 1, proposal_revision: 4, expected_revision: 0, reason: "Origem verificada", lead_id: 11, sale_id: 9, negotiation_id: 5, sale_revision: 2, negotiation_revision: 6 });
  h.slots[5] = "Motivo alterado";
  await button(h, "Vincular").props.onClick();
  assert.notEqual(calls[2][1], calls[0][1]);
});
test("conflict blocks writes; denied response removes private data", async () => {
  for (const code of ["PT409", "42501"]) {
    const h = harness({ command: async () => { throw new api.CommercialChainError(code, "Fixture denial"); } });
    await button(h, "Vincular").props.onClick();
    if (code === "PT409") assert.equal(button(h, "Vincular").props.disabled, true);
    else assert.doesNotMatch(h.html(), /<select|Synthetic|Vendas confirmadas/);
  }
});
test("unlink keeps history and stale evidence warning, requires reason", async () => {
  const data = fixture();
  data.chain = { lead_id: 11, sale_id: 9, negotiation_id: 5, proposal_revision: 3, sale_revision: 2, negotiation_revision: 6, revision: 8 };
  data.events = [{ id: 1, revision: 8, action: "link", reason: "Synthetic history", created_at: "2026-12-07", before_data: null, after_data: data.chain }];
  const calls = []; const h = harness({ data, command: async (...args) => { calls.push(args); return {}; } });
  assert.match(h.html(), /Vinculo desatualizado/); assert.match(h.html(), /Synthetic history/);
  h.slots[5] = ""; assert.equal(button(h, "Desvincular").props.disabled, true);
  h.slots[5] = "Remover origem incorreta";
  await button(h, "Desvincular").props.onClick();
  assert.deepEqual(calls[0][2], { action: "unlink", proposal_id: 1, proposal_revision: 4, expected_revision: 8, reason: "Remover origem incorreta" });
});
