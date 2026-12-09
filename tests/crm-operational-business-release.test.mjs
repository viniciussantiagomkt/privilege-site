import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
const read = file => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
test("ordered business release changes only its blanket gate, preserves media and private portfolios", async () => {
  const db = new PGlite();
  const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
  async function actor(id, query, args = []) {
    await db.exec("begin; set local role authenticated");
    try {
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [id]);
      const result = await db.query(query, args); await db.exec("commit"); return result.rows;
    } catch (error) { await db.exec("rollback"); throw error; }
  }
  const save = id => actor(id, "select public.crm_save_proposal(null,0,$1,$2::jsonb) r", [randomUUID(), JSON.stringify({ client_id: 1, property_id: 1, value: "500000.00" })]);
  const media = async () => (await db.query(`select polname,pg_get_expr(polqual,polrelid) u,pg_get_expr(polwithcheck,polrelid) c from pg_policy where polrelid='storage.objects'::regclass order by polname`)).rows;
  const definitions = async () => (await db.query(`select n.nspname,p.proname,md5(p.prosrc) body,p.proowner,p.proconfig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','crm_private') order by n.nspname,p.proname,p.oid`)).rows;
  try {
    await db.exec(read("tests/fixtures/crm-schema-20261019.sql"));
    await db.exec("create role service_role nologin");
    for (const file of readdirSync("supabase/migrations").filter(f => f >= "20261019").sort()) await db.exec(read(`supabase/migrations/${file}`));
    await db.exec("insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic release')");
    for (const id of [A, B]) {
      await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${id}@example.invalid`]);
      await db.query("insert into user_roles(id,role) values($1,'broker')", [id]);
      await db.query("insert into brokers(id,name,active) values($1,'Synthetic',true)", [id]);
    }
    await db.query("insert into clients(id,name,broker_id) values(1,'Known synthetic A',$1)", [A]);
    await db.query("insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id) overriding system value values(1,'Known synthetic','hml-release','Synthetic','Synthetic','casas','500000',$1,$1)", [A]);
    for (const file of ["crm_proposal_workflow_v1.sql"]) await db.exec(read(`supabase/proposed/${file}`));
    const restricted = readFileSync("supabase/historical/20261126200403_crm_restricted_preview_capabilities.sql");
    assert.equal(createHash("sha256").update(restricted).digest("hex"), "eda35818c0c89c997bfb81e819ee5746e65088fd4bd9b0c5ad44b8461b5dc763");
    await db.exec(restricted.toString());
    await assert.rejects(save(A), { code: "42501" });
    assert.equal((await db.query("select has_function_privilege('authenticated','public.crm_management_metrics(integer)','execute') allowed")).rows[0].allowed, false);
    const policies = await media(), bodies = await definitions();
    await db.exec(read("supabase/proposed/crm_operational_business_release_v1.sql"));
    assert.ok((await save(A))[0].r.id);
    await assert.rejects(save(B), { code: "42501" });
    assert.equal((await actor(B, "select * from public.clients where id=1")).length, 0);
    assert.deepEqual(await media(), policies);
    assert.deepEqual(await definitions(), bodies);
    assert.equal((await db.query("select has_function_privilege('authenticated','public.crm_management_metrics(integer)','execute') allowed")).rows[0].allowed, true);
    assert.equal((await db.query("select has_function_privilege('anon','public.crm_management_metrics(integer)','execute') allowed")).rows[0].allowed, false);
    await assert.rejects(actor(A, "update public.properties set images=array['https://example.invalid/synthetic.jpg'] where id=1"), e => e.code === "42501" && /Media changes unavailable/.test(e.message));
    await assert.rejects(db.exec(read("supabase/proposed/crm_operational_business_release_v1.sql")), { code: "55000" });
    await db.exec("rollback");
    assert.deepEqual(await media(), policies);
    assert.equal((await db.query("select count(*)::int n from public.proposals")).rows[0].n, 1);
  } finally { await db.close(); }
});
