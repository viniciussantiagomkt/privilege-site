import test from "node:test";
import assert from "node:assert/strict";
import { createLocalCommerce } from "../scripts/crm-local-commerce.mjs";
import { demoData, DEMO_PROFILES } from "./fixtures/operational-demo-data.mjs";
import { mkdir, mkdtemp } from "node:fs/promises";
import path from "node:path";

test("persistent database rejects path traversal before any database or directory is created", async () => {
  const root = path.join(process.env.LOCALAPPDATA || "C:/invalid", "PrivilegeCRM-Operations");
  for (const storageDir of [root, root + path.sep + ".." + path.sep + "outside", "relative-directory"])
    await assert.rejects(createLocalCommerce({ storageDir, data: {}, profiles: [] }), /private local operations directory/);
});

test("local commerce adapter uses real portfolio RLS and durable writes, never a remote provider", async () => {
  const store = await createLocalCommerce({ memory: true, proposedFiles: [], data: demoData(), profiles: DEMO_PROFILES });
  const [a, b] = DEMO_PROFILES;
  const url = query => new URL("http://127.0.0.1/rest/v1/" + query);
  try {
    assert.equal((await store.rest(a, "clients", "GET", url("clients"))).length, 2);
    const page = await store.rest(a, "clients", "GET", url("clients?select=id,name&order=id.desc&offset=1&limit=1"));
    assert.equal(page.length, 1);
    assert.equal(page[0].id, 1);
    assert.deepEqual(Object.keys(page[0]).sort(), ["id", "name"]);
    assert.equal(page.totalCount, 2);
    assert.equal(page.offset, 1);
    const foreignCount = await store.rest(b, "clients", "GET", url("clients?id=eq.1&select=id"));
    assert.equal(foreignCount.totalCount, 0);
    assert.equal(JSON.stringify(page).includes("totalCount"), false);
    await assert.rejects(store.rest(a, "clients", "GET", url("clients?select=id,secret")), { code: "22023" });
    await assert.rejects(store.rest(a, "clients", "GET", url("clients?order=id.desc;drop")), { code: "22023" });
    await assert.rejects(store.rest(a, "clients", "GET", url("clients?offset=-1")), { code: "22023" });
    await assert.rejects(store.rest(a, "clients", "GET", url("clients?limit=502")), { code: "22023" });
    assert.equal((await store.rest(a, "crm_automation_preferences", "GET", url("crm_automation_preferences?order=owner_id"))).length, 0);
    const preference = { owner_id: a.id, share_followup: true, followup_days: 3 };
    await store.rest(a, "crm_automation_preferences", "POST", url("crm_automation_preferences"), preference, { mergeDuplicates: true });
    await store.rest(a, "crm_automation_preferences", "POST", url("crm_automation_preferences"), { ...preference, followup_days: 7 }, { mergeDuplicates: true });
    assert.equal((await store.rest(a, "crm_automation_preferences", "GET", url("crm_automation_preferences")))[0].followup_days, 7);
    assert.equal((await store.rest(b, "crm_automation_preferences", "GET", url("crm_automation_preferences"))).length, 0);
    await assert.rejects(store.rest(b, "crm_automation_preferences", "POST", url("crm_automation_preferences"), preference, { mergeDuplicates: true }), { code: "42501" });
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
