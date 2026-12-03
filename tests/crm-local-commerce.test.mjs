import test from "node:test";
import assert from "node:assert/strict";
import { createLocalCommerce } from "../scripts/crm-local-commerce.mjs";
import { demoData, DEMO_PROFILES } from "./fixtures/operational-demo-data.mjs";
import { mkdir, mkdtemp } from "node:fs/promises";
import path from "node:path";

test("local commerce adapter uses real portfolio RLS and durable writes, never a remote provider", async () => {
  const store = await createLocalCommerce({ memory: true, proposedFiles: [], data: demoData(), profiles: DEMO_PROFILES });
  const [a, b] = DEMO_PROFILES;
  const url = query => new URL("http://127.0.0.1/rest/v1/" + query);
  try {
    assert.equal((await store.rest(a, "clients", "GET", url("clients"))).length, 2);
    assert.equal((await store.rest(b, "clients", "GET", url("clients?id=eq.1"))).length, 0);
    const changed = await store.rest(b, "clients", "PATCH", url("clients?id=eq.1"), { notes: "Foreign change" });
    assert.equal(changed.length, 0);
    assert.equal((await store.rest(a, "clients", "GET", url("clients?id=eq.1")))[0].notes, "Preferência por Catolé");
    const [task] = await store.rest(a, "tasks", "POST", url("tasks"), { title: "Local persistent followup", broker_id: a.id, client_id: 1, property_id: 1, due_at: "2026-12-05T10:00:00Z" });
    assert.ok(task.id > 4);
    assert.equal((await store.rest(a, "tasks", "GET", url(`tasks?id=eq.${task.id}`)))[0].title, task.title);
    assert.equal((await store.rest(b, "tasks", "GET", url(`tasks?id=eq.${task.id}`))).length, 0);
    await assert.rejects(store.rest({ ...a, role: "admin" }, "clients", "GET", url("clients")), { code: "42501" });
    await assert.rejects(store.rest(a, "tasks", "PATCH", url("tasks"), { title: "Unbounded" }), { code: "42501" });
    assert.equal(store.supports("set_user_role"), false);
    await assert.rejects(store.rpc(a, "set_user_role", {}), { code: "PGRST202" });
  } finally { await store.close(); }
});

test("private file-backed PostgreSQL survives closing and reopening without reseeding", { skip: !process.env.LOCALAPPDATA }, async () => {
  const root = path.join(process.env.LOCALAPPDATA, "PrivilegeCRM-Operations", "local-persistence-tests");
  await mkdir(root, { recursive: true });
  const storageDir = await mkdtemp(path.join(root, "commerce-"));
  const options = { storageDir, proposedFiles: [], data: demoData(), profiles: DEMO_PROFILES };
  const a = DEMO_PROFILES[0];
  let store = await createLocalCommerce(options);
  const url = new URL("http://127.0.0.1/rest/v1/tasks");
  const [task] = await store.rest(a, "tasks", "POST", url, { title: "Durability fixture", broker_id: a.id, due_at: "2026-12-06T10:00:00Z" });
  await store.close();
  store = await createLocalCommerce(options);
  try {
    const row = await store.rest(a, "tasks", "GET", new URL(`http://127.0.0.1/rest/v1/tasks?id=eq.${task.id}`));
    assert.equal(row.length, 1);
    assert.equal(row[0].title, "Durability fixture");
  } finally { await store.close(); }
  // Private synthetic database is retained, not deleted as an implicit cleanup.
});
