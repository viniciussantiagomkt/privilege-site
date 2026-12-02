import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import ts from "typescript";

const m = new Module("deal-followup");
m._compile(ts.transpileModule(fs.readFileSync("lib/crm/deal-followup.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, "deal-followup");
const { ownFollowupProposal, followupPayload, linkedFollowup, followupMarker, FOLLOWUP_STEPS, persistFollowup } = m.exports;
const proposal = { id: 12, broker_id: "a", client_id: 2, property_id: 3, status: "aceita" };
const data = { proposals: [proposal], clients: [{ id: 2, broker_id: "a" }], properties: [{ id: 3 }] };
const due = "2026-12-03T12:00:00Z";

test("requires a known own proposal, own client and loaded property", () => {
  assert.equal(ownFollowupProposal(data, "a", 12), proposal);
  for (const user of ["", "b"]) assert.equal(ownFollowupProposal(data, user, 12), undefined);
  assert.equal(ownFollowupProposal(data, "a", 99), undefined);
  for (const patch of [{ clients: [] }, { properties: [] }, { clients: [{ id: 2, broker_id: "b" }] }])
    assert.equal(ownFollowupProposal({ ...data, ...patch }, "a", 12), undefined);
});

test("all operational steps persist only existing task columns and explicit proposal marker", () => {
  for (const step of Object.keys(FOLLOWUP_STEPS)) {
    const payload = followupPayload(proposal, "a", step, due);
    assert.deepEqual(Object.keys(payload).sort(), ["title", "description", "broker_id", "client_id", "property_id", "lead_id", "due_at", "status"].sort());
    assert.equal(payload.client_id, 2);
    assert.equal(payload.property_id, 3);
    assert.equal(payload.broker_id, "a");
    assert.equal(payload.status, "pendente");
    assert.equal(payload.due_at, "2026-12-03T12:00:00.000Z");
    assert.ok(payload.description.startsWith(followupMarker(12)));
    assert.ok(payload.title.length <= 160);
    assert.ok(payload.description.length <= 2000);
  }
});

test("rejects foreign ownership, terminal or unknown statuses and incomplete links", () => {
  for (const patch of [{ broker_id: "b" }, { client_id: null }, { property_id: null }, ...["recusada", "cancelada", "unknown"].map(status => ({ status }))])
    assert.throws(() => followupPayload({ ...proposal, ...patch }, "a", "retorno", due));
  assert.throws(() => followupPayload(proposal, "", "retorno", due));
  for (const status of ["rascunho", "enviada", "em_negociacao", "aceita"])
    assert.equal(followupPayload({ ...proposal, status }, "a", "retorno", due).status, "pendente");
});

test("rejects invalid dates, step injection and invalid proposal identifiers", () => {
  for (const date of ["", "invalid"]) assert.throws(() => followupPayload(proposal, "a", "retorno", date));
  for (const step of ["unknown", "__proto__", "toString"]) assert.throws(() => followupPayload(proposal, "a", step, due));
  for (const id of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => followupMarker(id));
});

test("task link is exact, not inferred from the same client or similar proposal ID", () => {
  const task = followupPayload(proposal, "a", "retorno", due);
  assert.equal(linkedFollowup(task, proposal, "a"), true);
  for (const patch of [{ broker_id: "b" }, { client_id: 5 }, { property_id: 7 }, { description: null },
    { description: "Retorno genérico" }, { description: followupMarker(123) }, { description: `note ${followupMarker(12)}` }])
    assert.equal(linkedFollowup({ ...task, ...patch }, proposal, "a"), false);
});

test("Deals has bounded private reads, retry idempotency, concurrency guard and AgendaEditor reuse", () => {
  const source = fs.readFileSync("components/crm/Deals.tsx", "utf8");
  assert.match(source, /limit\(51\)/);
  assert.match(source, /is\("deleted_at", null\)/);
  assert.match(source, /persistFollowup\(supabase, payload, actionId\)/);
  assert.match(source, /eq\("updated_at", task.updated_at\)/);
  assert.match(source, /if \(saving.current\) return false/);
  assert.match(source, /<AgendaEditor mode="task" editing=\{editing\} clientSeed=/);
  assert.match(source, /if \(!active\) return/);
  assert.match(source, /\["session", "proposals", "clients", "properties"\]/);
});

test("persistence confirms insert and verifies an ignored retry without overwriting the task", async () => {
  const payload = followupPayload(proposal, "a", "retorno", due);
  for (const first of [{ data: { id: 1 }, error: null }, { data: null, error: null },
    { data: null, error: { message: "denied" } }]) {
    const calls = [];
    const query = {
      upsert(row, options) { calls.push(["upsert", row, options]); return this; },
      select() { return this; }, eq(key, value) { calls.push([key, value]); return this; },
      async maybeSingle() { return first; },
      async single() { calls.push(["confirm"]); return { data: { id: 1 }, error: null }; },
    };
    const client = { from(table) { assert.equal(table, "tasks"); return query; } };
    const result = await persistFollowup(client, payload, "stable-action");
    assert.deepEqual(calls[0], ["upsert", { ...payload, quick_action_id: "stable-action" }, { onConflict: "quick_action_id", ignoreDuplicates: true }]);
    if (!first.error && !first.data) {
      assert.deepEqual(calls.slice(1), [["broker_id", "a"], ["quick_action_id", "stable-action"], ["confirm"]]);
    } else assert.equal(calls.length, 1);
    assert.equal(result.error, first.error);
  }
});

test("unreadable ignored retry is not reported as success", async () => {
  const denied = { error: { message: "unconfirmed" } };
  const q = { upsert() { return this; }, select() { return this; }, eq() { return this; },
    async maybeSingle() { return { data: null, error: null }; }, async single() { return denied; } };
  assert.equal(await persistFollowup({ from: () => q }, followupPayload(proposal, "a", "retorno", due), "retry"), denied);
});
