import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import ts from "typescript";

const require = Module.createRequire(import.meta.url);
function compile(file, deps = {}) {
  const m = new Module(file);
  m.require = name => Object.hasOwn(deps, name) ? deps[name] : require(name);
  m._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, file);
  return m.exports;
}
const api = compile("lib/crm/agenda-conflicts.ts");
const task = { id: 1, title: "Retorno sintetico", due_at: "2026-12-01T15:00:00Z", status: "pendente", broker_id: "synthetic-a" };
const visit = { id: 1, scheduled_at: "2026-12-01T12:00:00-03:00", status: "confirmada", broker_id: "synthetic-a" };
const snapshot = { tasks: [task], visits: [visit] };
const candidate = { kind: "task", id: 1, date: task.due_at, brokerId: task.broker_id };

test("commercial followups neither reserve slots nor collide when edited; deleted tasks release slots", () => {
  const followup = { ...task, reserves_schedule: false };
  assert.deepEqual(api.agendaConflicts({ tasks: [followup], visits: [visit] }, candidate), []);
  assert.deepEqual(api.agendaConflicts({ tasks: [followup], visits: [] }, { ...candidate, kind: "visit", id: 9 }), []);
  assert.deepEqual(api.agendaConflicts(snapshot, { ...candidate, reservesSchedule: false }), []);
  assert.deepEqual(api.agendaConflicts({ tasks: [{ ...task, deleted_at: "2026-12-01T15:00:00Z" }], visits: [] }, { ...candidate, id: 9 }), []);
  assert.equal(api.agendaConflicts(snapshot, { ...candidate, id: 9 }).length, 2, "legacy tasks remain exclusive");
});

test("cross-type collisions exclude only the same entity and normalize offsets", () => {
  assert.deepEqual(api.agendaConflicts(snapshot, candidate), [{ kind: "visit", row: visit }]);
  assert.equal(api.agendaConflicts(snapshot, { ...candidate, id: undefined }).length, 2);
});
test("different owners, invalid dates and adjacent starts do not collide", () => {
  for (const patch of [{ brokerId: "synthetic-b" }, { brokerId: "" }, { date: "invalid" }, { date: "2026-12-01T15:01:00Z" }])
    assert.deepEqual(api.agendaConflicts(snapshot, { ...candidate, ...patch }), []);
});
test("minute-precision editor catches persisted seconds and milliseconds", () => {
  const data = { tasks: [{ ...task, id: 2, due_at: "2026-12-01T15:00:59.999Z" }], visits: [] };
  assert.equal(api.agendaConflicts(data, candidate).length, 1);
  assert.equal(api.agendaConflicts(data, { ...candidate, date: "2026-12-01T15:01:00Z" }).length, 0);
  assert.equal(api.agendaConflicts(data, { ...candidate, date: "2026-12-01T12:00:00-03:00" }).length, 1);
});
test("closed records do not reserve time; remarcada remains active", () => {
  for (const status of ["cancelada", "realizada"])
    assert.deepEqual(api.agendaConflicts({ tasks: [], visits: [{ ...visit, status }] }, candidate), []);
  for (const status of ["cancelada", "concluida"])
    assert.deepEqual(api.agendaConflicts({ tasks: [{ ...task, status }], visits: [] }, { ...candidate, id: 2 }), []);
  assert.equal(api.agendaConflicts({ tasks: [], visits: [{ ...visit, status: "remarcada" }] }, candidate).length, 1);
});
const check = (data = snapshot, editing = task, user = task.broker_id, broker = task.broker_id, date = task.due_at, unavailable = false) =>
  api.agendaEditError(data, editing, "task", user, broker, date, unavailable);
test("guards unavailable snapshots, session loss, foreign owner, reassignment and stale edits", () => {
  assert.ok(check(snapshot, task, "", task.broker_id));
  assert.ok(check(snapshot, task, "synthetic-b"));
  assert.ok(check(snapshot, task, task.broker_id, "synthetic-b"));
  assert.ok(check({ tasks: [], visits: [] }));
  assert.ok(check({ ...snapshot, tasks: [{ ...task, title: "Changed" }] }));
  assert.ok(check(snapshot, task, task.broker_id, task.broker_id, task.due_at, true));
  assert.ok(check(snapshot, task, task.broker_id, task.broker_id, "invalid"));
  assert.equal(check(), "");
});
test("closed schedules cannot move, active schedules can; helpers never mutate snapshots", () => {
  const closed = { ...task, status: "concluida" };
  const data = { tasks: [closed], visits: [] };
  assert.ok(check(data, closed, task.broker_id, task.broker_id, "2026-12-02T15:00:00Z"));
  assert.equal(check(data, closed), "");
  const before = JSON.stringify(snapshot);
  assert.equal(check(snapshot, task, task.broker_id, task.broker_id, "2026-12-02T15:00:00Z"), "");
  api.agendaConflicts(snapshot, candidate);
  assert.equal(JSON.stringify(snapshot), before);
});

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  for (const child of [node.props?.children].flat(Infinity)) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
}
test("editor submit capture blocks collisions/errors without entering persistence, allows resolved date", () => {
  let message = "", focused = false;
  const ctx = { data: { ...snapshot, clients: [], properties: [], leads: [], brokers: [] },
    errors: {}, userId: task.broker_id, role: "broker", query: "", routeSearch: "" };
  const states = ["tasks", new Date("2026-12-01"), "task", task, "pending", "all", null];
  let index = 0;
  const react = { useState: () => [states[index++], value => { message = value; }], useId: () => "synthetic-error", useRef: () => ({ current: { focus: () => { focused = true; } } }) };
  const ui = new Proxy({}, { get: (_, key) => String(key) });
  const { Agenda } = compile("components/crm/Agenda.tsx", {
    react, "./Workspace": { useWorkspace: () => ctx }, "./useEntityIntent": { useEntityIntent() {} },
    "./AgendaEditor": { AgendaEditor: "ExistingEditor" }, "./TaskCompleteButton": { TaskCompleteButton: "Complete" },
    "./VisitOutcomes": { VisitOutcomes: "VisitOutcomes" },
    "@/lib/crm/agenda-conflicts": api, "@/lib/crm/broker-workspace": {},
    "@/lib/crm/operations": { agendaStatusMatches: () => true, inAgendaPeriod: () => true },
    "@/lib/crm/model": { matches: () => true, dateTime: date => date }, "@/lib/supabase": {}, "./UI": ui,
  });
  const wrapper = find(Agenda(), node => node.type?.name === "GuardedAgendaEditor");
  assert.ok(wrapper);
  const tree = wrapper.type(wrapper.props);
  assert.ok(find(tree, node => node.type === "ExistingEditor"));
  assert.ok(find(tree, node => node.props?.role === "alert"));
  const originalForm = globalThis.HTMLFormElement, originalData = globalThis.FormData;
  class SyntheticForm {}
  let date = task.due_at;
  globalThis.HTMLFormElement = SyntheticForm;
  globalThis.FormData = class { get(key) { return key === "due_at" ? date : ""; } };
  try {
    const submit = () => {
      let blocked = false, stopped = false;
      tree.props.onSubmitCapture({ target: new SyntheticForm(), preventDefault() { blocked = true; }, stopPropagation() { stopped = true; } });
      assert.equal(blocked, stopped);
      return blocked;
    };
    assert.equal(submit(), true);
    assert.match(message, /Horario ocupado/);
    assert.equal(focused, true);
    date = "2026-12-02T15:00:00Z";
    assert.equal(submit(), false);
    assert.equal(message, "");
    ctx.errors.visits = "Synthetic load failure";
    assert.equal(submit(), true);
    assert.match(message, /indisponivel/);
    assert.equal(date, "2026-12-02T15:00:00Z");
  } finally {
    globalThis.HTMLFormElement = originalForm;
    globalThis.FormData = originalData;
  }
  ctx.userId = "synthetic-b";
  const changedIdentity = wrapper.type(wrapper.props);
  assert.equal(find(changedIdentity, node => node.type === "ExistingEditor"), null);
  assert.equal(changedIdentity.props.role, "alert");
});

test("reused editor updates the same ID, preserves status/links and returns false on persistence failure", async () => {
  let payload, selectedId, fail = true;
  const ctx = {
    data: { clients: [], properties: [], leads: [], brokers: [] }, userId: task.broker_id,
    run: async action => !(await action()).error,
  };
  const chain = {
    update(value) { payload = value; return this; },
    eq(key, value) { assert.equal(key, "id"); selectedId = value; return this; },
    select() { return this; }, async single() { return { error: fail ? { message: "Synthetic failure" } : null }; },
  };
  const { AgendaEditor } = compile("components/crm/AgendaEditor.tsx", {
    react: { useRef: () => ({ current: null }) },
    "./Workspace": { useWorkspace: () => ctx },
    "@/lib/supabase": { supabase: { from: table => { assert.equal(table, "tasks"); return chain; } } },
    "./UI": { EntityForm: "Form", text: (f, k) => String(f.get(k) || ""), optional: (f, k) => f.get(k) || null,
      numberId: (f, k) => Number(f.get(k)) || null },
  });
  const tree = AgendaEditor({ mode: "task", editing: task, onClose() {} });
  const form = find(tree, node => node.type === "Form");
  const data = new FormData();
  data.set("title", task.title);
  data.set("due_at", "2026-12-02T15:00:00Z");
  data.set("client_id", "123");
  assert.equal(await form.props.onSubmit(data), false);
  assert.equal(selectedId, task.id);
  assert.equal(payload.due_at, "2026-12-02T15:00:00.000Z");
  assert.equal(payload.client_id, 123);
  assert.equal(payload.broker_id, task.broker_id);
  assert.equal(Object.hasOwn(payload, "status"), false);
  fail = false;
  assert.equal(await form.props.onSubmit(data), true);
});
