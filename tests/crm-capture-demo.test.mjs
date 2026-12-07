import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { Readable } from "node:stream";
import ts from "typescript";
import { demoData, DEMO_PROFILES } from "./fixtures/operational-demo-data.mjs";

function harness(commerce) {
  const source = fs.readFileSync("scripts/crm-local-demo.mjs", "utf8");
  const ast = ts.createSourceFile("demo.mjs", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let handler, scope;
  for (const statement of ast.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === "scoped") scope = statement.getText(ast);
    if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(ast) === "api" && ts.isCallExpression(declaration.initializer))
        handler = declaration.initializer.arguments[0].getText(ast);
    }
  }
  assert.ok(handler && scope);
  const data = demoData();
  const tokens = new Map(DEMO_PROFILES.map(p => [p.alias, { profile: p, exp: Date.now() / 1000 + 300 }]));
  const context = vm.createContext({ data, tokens, refresh: new Map(), DEMO_PROFILES, URL, commerce,
    origin: "http://127.0.0.1:3221", apiOrigin: "http://127.0.0.1:3223", session() { throw Error("Not used by these unit tests"); } });
  vm.runInContext(scope, context);
  const serve = vm.runInContext(`(${handler})`, context);
  return async function call(alias, method, url, body) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = method;req.url = url;req.headers = { authorization: `Bearer ${alias}` };
    let status, value;
    const res = { setHeader() {}, writeHead(code) { status = code; }, end(text) { value = text ? JSON.parse(text) : null; } };
    await serve(req, res);
    return { status, data: value };
  };
}
test("persistent local HTTP never falls back to memory for an unsupported surface", async () => {
  const call = harness({ supports: () => false, hasTable: () => false });
  const rpc = await call("a", "POST", "/rest/v1/rpc/crm_save_property_media", {});
  assert.equal(rpc.status, 404);
  assert.equal(rpc.data.code, "PGRST202");
  const table = await call("a", "GET", "/rest/v1/unknown_table");
  assert.equal(table.status, 404);
  assert.equal(table.data.code, "PGRST205");
});
const draft = { title: "HML local", location: "Local sintetico", slug: "hml-local", images: [], videos: [],
  broker_id: DEMO_PROFILES[0].id, workflow_status: "rascunho", publish_on_site: false, presentation_enabled: false };

test("local capture persists a private draft and same-record edits in memory only", async () => {
  const call = harness();
  const created = await call("a", "POST", "/rest/v1/properties", draft);
  assert.equal(created.status, 201);
  const row = created.data[0];
  assert.equal(row.owner_id, DEMO_PROFILES[0].id);
  assert.equal(row.publish_on_site, false);
  const edited = await call("a", "PATCH", `/rest/v1/properties?id=eq.${row.id}`, { ...draft, title: "Revisao sintetica" });
  assert.equal(edited.status, 200);
  assert.equal(edited.data[0].id, row.id);
  assert.equal(edited.data[0].title, "Revisao sintetica");
  const foreign = await call("b", "GET", `/rest/v1/properties?id=eq.${row.id}`);
  assert.deepEqual(foreign.data, []);
  assert.equal((await call("b", "PATCH", `/rest/v1/properties?id=eq.${row.id}`, draft)).status, 403);
});

test("local fixture writes reject reassignment, broad updates, publication and media changes", async () => {
  const call = harness();
  for (const patch of [{ broker_id: DEMO_PROFILES[1].id }, { owner_id: DEMO_PROFILES[1].id },
    { publish_on_site: true }, { presentation_enabled: true }, { deleted_at: null },
    { workflow_status: "aprovado" }, { images: ["https://example.invalid/not-uploaded.webp"] }])
    assert.equal((await call("a", "POST", "/rest/v1/properties", { ...draft, ...patch })).status, 403);
  assert.equal((await call("a", "PATCH", "/rest/v1/properties", draft)).status, 403);
  assert.equal((await call("a", "POST", "/rest/v1/properties", { ...draft, title: "" })).status, 400);
});

test("local owner links require an owned property and an owned owner-type contact", async () => {
  const call = harness();
  const row = (await call("a", "POST", "/rest/v1/properties", draft)).data[0];
  const link = { contact_id: 2, property_id: row.id, relation: "proprietario" };
  assert.equal((await call("a", "POST", "/rest/v1/crm_contact_links", link)).status, 201);
  assert.equal((await call("a", "POST", "/rest/v1/crm_contact_links", link)).status, 409);
  assert.equal((await call("b", "POST", "/rest/v1/crm_contact_links", link)).status, 403);
  assert.equal((await call("a", "POST", "/rest/v1/crm_contact_links", { ...link, contact_id: 3 })).status, 403);
  assert.equal((await call("a", "POST", "/rest/v1/crm_contact_links", { ...link, contact_id: 1 })).status, 403);
});

test("demo broker directory is explicit and media RPC cannot pretend to upload", async () => {
  const call = harness();
  const brokers = await call("a", "POST", "/rest/v1/rpc/crm_eligible_brokers", {});
  assert.deepEqual(brokers.data.map(b => b.alias), ["a", "b"]);
  const row = (await call("a", "POST", "/rest/v1/properties", draft)).data[0];
  assert.equal((await call("a", "POST", "/rest/v1/rpc/crm_save_property_media", { target_property_id: row.id, image_urls: [], video_urls: [] })).status, 200);
  assert.equal((await call("b", "POST", "/rest/v1/rpc/crm_save_property_media", { target_property_id: row.id, image_urls: [], video_urls: [] })).status, 403);
  assert.equal((await call("a", "POST", "/rest/v1/rpc/crm_save_property_media", { target_property_id: row.id, image_urls: ["https://example.invalid/not-uploaded.webp"], video_urls: [] })).status, 403);
  assert.equal((await call("a", "POST", "/rest/v1/rpc/crm_save_quick_client", {})).status, 404);
});
