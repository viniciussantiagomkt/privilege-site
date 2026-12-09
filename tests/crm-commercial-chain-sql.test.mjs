import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
const sql = path => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

// Real PostgreSQL/WASM and synthetic SQL roles/claims. Not HTTP or Supabase Auth.
test("commercial chain: complete historical foundation, durable references and isolated commands", async t => {
  const db = new PGlite();
  const ids = Object.fromEntries(["a", "b", "manager", "admin", "visitor", "disabled", "inactive", "banned"].map(k => [k, randomUUID()]));
  async function actor(who, query, args = []) {
    await db.exec(`begin; set local role ${who === "anon" ? "anon" : "authenticated"}`);
    try {
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [ids[who] || ""]);
      const { rows } = await db.query(query, args);
      await db.exec("commit"); return rows;
    } catch (e) { await db.exec("rollback"); throw e; }
  }
  const rpc = async (who, name, args = []) => (await actor(who, `select public.${name}(${args.map((_, i) => `$${i + 1}`).join(",")}) r`, args))[0].r;
  const load = (who, id = null) => rpc(who, "crm_commercial_chain_load", [id]);
  const command = (who, body, key = randomUUID()) => rpc(who, "crm_commercial_chain_command", [key, JSON.stringify(body)]);
  const save = (who, id, rev, body) => rpc(who, "crm_save_proposal", [id, rev, randomUUID(), JSON.stringify(body)]);
  const rejects = (fn, code, message) => assert.rejects(fn, e => { assert.equal(e.code, code); if (message) assert.equal(e.message, message); return true; });
  try {
    await db.exec(sql("tests/fixtures/crm-schema-20261019.sql"));
    await db.exec("create role service_role nologin");
    const migrations = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();
    assert.equal(migrations.length, 25);
    const represented = (await db.query("select version from supabase_migrations.schema_migrations")).rows.map(r => r.version);
    assert.equal(represented.length, 11);
    await db.exec("insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic local organization')");
    for (const [who, id] of Object.entries(ids)) {
      await db.query("insert into auth.users(id,email,banned_until) values($1,$2,$3)", [id, `${who}@example.invalid`, who === "banned" ? "2099-01-01" : null]);
      await db.query("insert into user_roles(id,role,disabled_at) values($1,$2,$3)", [id, ["manager", "admin", "visitor"].includes(who) ? who : "broker", who === "disabled" ? "2020-01-01" : null]);
      await db.query("insert into brokers(id,name,active) values($1,$2,$3)", [id, who, who !== "inactive"]);
    }
    for (const [i, who] of ["a", "b", "manager", "admin"].entries()) {
      const ref = i + 1;
      await db.query("insert into clients(id,name,broker_id) values($1,$2,$3)", [ref, `Synthetic ${who}`, ids[who]]);
      await db.query("insert into leads(id,name,broker_id,origin_type) values($1,$2,$3,'personal')", [ref, `Synthetic ${who}`, ids[who]]);
      await db.query("insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id,workflow_status,publish_on_site) overriding system value values($1,$2,$3,'Fixture','Fixture','casas','100000',$4,$4,'rascunho',false)", [ref, `Synthetic ${who}`, `chain-${ref}`, ids[who]]);
      await db.query("insert into proposals(id,broker_id,client_id,property_id,value,status) values($1,$2,$1,$1,100,'aceita')", [ref, ids[who]]);
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids[who]]);
      await db.query("insert into sales(id,broker_id,client_id,property_id,value) values($1,$2,$1,$1,100)", [ref, ids[who]]);
      await db.query("insert into negotiations(id,proposal_id) values($1,$1)", [ref]);
    }
    await db.query("select set_config('request.jwt.claim.sub','',false)");
    for (const file of migrations.filter(f => !represented.includes(f.split("_")[0]))) await db.exec(sql(`supabase/migrations/${file}`));
    await db.exec("insert into sale_confirmations(sale_id,revision,status) select id,revision,'pending' from sales");
    await db.exec("select setval(pg_get_serial_sequence('public.proposals','id'),100)");
    await db.exec(sql("supabase/proposed/crm_proposal_workflow_v1.sql"));
    await db.exec(sql("supabase/proposed/crm_commercial_chain_v1.sql"));
    let payload = { action: "link", proposal_id: 1, lead_id: 1, negotiation_id: 1, sale_id: 1,
      expected_revision: 0, proposal_revision: 0, negotiation_revision: 0, sale_revision: 1, reason: "Origem confirmada manualmente" };
    let chain;
    await t.test("old rows remain unlinked; IDs with same client/property never imply origin", async () => {
      const view = await load("a", 1);
      assert.equal(view.chain, null); assert.equal(view.events.length, 0);
      assert.equal(view.financial.confirmed_linked_sales, 0); assert.equal(view.financial.cost_status, "missing"); assert.equal(view.financial.roi, null);
      assert.deepEqual(view.leads.map(x => x.id), [1]); assert.deepEqual(view.sales.map(x => x.id), [1]);
      assert.equal((await db.query("select count(*)::int n from sales")).rows[0].n, 4);
    });
    await t.test("valid foreign IDs stay strict 42501 even when revision is stale", async () => {
      for (const who of ["a", "b", "manager", "admin"]) {
        const own = ["a", "b", "manager", "admin"].indexOf(who) + 1;
        const other = own === 1 ? 2 : 1;
        const body = { ...payload, proposal_id: own, lead_id: own, sale_id: own, negotiation_id: own };
        for (const field of ["proposal_id", "lead_id", "sale_id", "negotiation_id"]) await rejects(() => command(who, { ...body, [field]: other, expected_revision: 999 }), "42501");
        await rejects(() => load(who, other), "42501");
      }
      for (const who of ["anon", "visitor", "disabled", "inactive", "banned"]) {
        await rejects(() => load(who), "42501"); await rejects(() => command(who, payload), "42501");
      }
    });
    await t.test("bind, exact replay, named conflicts, persisted before/after and no review side effects", async () => {
      const key = randomUUID(); chain = await command("a", payload, key);
      assert.equal(chain.revision, 1); assert.equal(chain.sale_id, 1);
      assert.deepEqual(await command("a", payload, key), chain);
      await rejects(() => command("a", { ...payload, reason: "Alterado" }, key), "PT409", "REQUEST_REUSED");
      await rejects(() => command("a", payload), "PT409", "STALE_CHAIN_OR_PROPOSAL");
      assert.equal((await load("a", 1)).events.length, 1);
      assert.equal((await load("a", 1)).events[0].before_data, null);
      assert.equal((await db.query("select status from sale_confirmations where sale_id=1")).rows[0].status, "pending");
      assert.equal((await load("a", 1)).financial.confirmed_linked_sales, 0);
    });
    await t.test("independent review only; accepted snapshot goes stale after edits", async () => {
      await rejects(() => rpc("a", "crm_review_sale", [1, 1, "confirmed", "Autoaprovacao"]), "42501");
      await rpc("manager", "crm_review_sale", [1, 1, "confirmed", "Revisao independente"]);
      assert.equal((await load("a", 1)).financial.confirmed_linked_sales, 1);
      await save("a", 1, 0, { workflow_terms: "Nova condicao" });
      assert.equal((await load("a", 1)).financial.confirmed_linked_sales, 0);
      payload = { ...payload, expected_revision: 1, proposal_revision: 1 };
      chain = await command("a", payload);
      assert.equal((await load("a", 1)).financial.confirmed_linked_sales, 1);
      await actor("a", "update sales set value=110 where id=1");
      assert.equal((await load("a", 1)).financial.confirmed_linked_sales, 0);
      await rejects(() => command("a", { ...payload, expected_revision: 2 }), "PT409", "STALE_SALE");
      chain = await command("a", { ...payload, expected_revision: 2, sale_revision: 2 });
      assert.equal((await load("a", 1)).financial.confirmed_linked_sales, 0);
      await rpc("admin", "crm_review_sale", [1, 2, "confirmed", "Revisao atualizada"]);
      assert.equal((await load("a", 1)).financial.confirmed_linked_sales, 1);
    });
    await t.test("archived lead: strict command/replay denial, no live options, intact chain/history/review", async () => {
      const body = { ...payload, expected_revision: chain.revision, sale_revision: 2 };
      const key = randomUUID(); chain = await command("a", body, key);
      const before = await load("a", 1);
      await db.exec('update leads set deleted_at=now() where id=1');
      const archived = await load("a", 1);
      assert.deepEqual(archived.leads, []); assert.equal(archived.coverage.leads.total, 0);
      assert.equal(archived.financial.confirmed_linked_sales, 0);
      assert.deepEqual(archived.chain, before.chain); assert.deepEqual(archived.events, before.events);
      await rejects(() => command("a", body, key), "42501");
      await rejects(() => command("a", { ...body, expected_revision: 999 }), "42501");
      assert.equal((await db.query("select status from sale_confirmations where sale_id=1 and revision=2")).rows[0].status, "confirmed");
      chain = await command("a", { action:"unlink", proposal_id:1, proposal_revision:1, expected_revision:chain.revision, reason:"Correcao com origem arquivada" });
      assert.equal(chain.lead_id,null);
      await rejects(() => command("a", { ...body, expected_revision:chain.revision }), "42501");
      await db.exec('update leads set deleted_at=null where id=1');
      chain = await command("a", { ...body, expected_revision:chain.revision });
      assert.equal((await load("a", 1)).financial.confirmed_linked_sales, 1);
    });
    await t.test("unlink reason, CAS and atomic receipts; existing sale/review preserved", async () => {
      const body = { action: "unlink", proposal_id: 1, proposal_revision: 1, expected_revision: chain.revision, reason: "Correcao de origem" };
      await rejects(() => command("a", { ...body, reason: " " }), "22023");
      chain = await command("a", body);
      assert.equal(chain.lead_id, null); assert.equal(chain.sale_id, null);
      const view = await load("a", 1);
      assert.equal(view.financial.confirmed_linked_sales, 0);
      assert.equal(view.events[0].before_data.sale_id, 1); assert.equal(view.events[0].after_data.sale_id, null);
      assert.equal((await db.query("select status from sale_confirmations where sale_id=1")).rows[0].status, "confirmed");
      await rejects(() => command("a", { ...body, expected_revision: chain.revision }), "PT409", "ALREADY_UNLINKED");
    });
    await t.test("bind draft before acceptance, then exact accepted version and sale; unique sale linkage", async () => {
      let p = await save("a", null, 0, { client_id: 1, property_id: 1, value: "100" });
      const base = { action: "link", proposal_id: p.id, lead_id: 1, expected_revision: 0, proposal_revision: p.workflow_revision, reason: "Lead antes do aceite" };
      const draft = await command("a", base); assert.equal(draft.sale_id, null);
      await rejects(() => command("a", { ...base, expected_revision: 1, sale_id: 1, sale_revision: 2 }), "PT409", "ACCEPTED_PROPOSAL_REQUIRED");
      p = await save("a", p.id, p.workflow_revision, { status: "aceita" });
      await command("a", { ...base, expected_revision: 1, proposal_revision: p.workflow_revision, sale_id: 1, sale_revision: 2 });
      await rejects(() => command("a", { ...payload, expected_revision: chain.revision, sale_revision: 2 }), "PT409", "SALE_ALREADY_LINKED");
      const other = await save("a", null, 0, { client_id: 1, property_id: 1, value: "100", status: "aceita" });
      await rejects(() => command("a", { ...base, proposal_id: other.id, negotiation_id: 1, negotiation_revision: 0 }), "PT409", "NEGOTIATION_MISMATCH");
    });
    await t.test("direct writes/private tables/receipts denied and immutable evidence", async () => {
      for (const table of ["crm_commercial_chains", "crm_commercial_chain_events", "crm_commercial_chain_receipts"]) {
        for (const query of [`select * from ${table}`, `delete from ${table}`, `update ${table} set owner_id=owner_id`]) await rejects(() => actor("a", query), "42501");
      }
      await rejects(() => db.exec("delete from crm_commercial_chain_events"), "42501");
      await rejects(() => db.exec("update crm_commercial_chain_receipts set result='{}'"), "42501");
    });
    await t.test("manager/admin own portfolios, stale negotiation, live reference ownership and atomic failure", async () => {
      for (const [who, ref] of [["manager", 3], ["admin", 4]]) {
        const body = { ...payload, proposal_id: ref, lead_id: ref, sale_id: ref, negotiation_id: ref, expected_revision: 0, proposal_revision: 0 };
        const c = await command(who, body);
        assert.equal(c.owner_id, ids[who]);
        assert.equal((await load(who, ref)).events.length, 1);
        await rejects(() => command(who, { ...body, expected_revision: 1, negotiation_revision: 999 }), "PT409", "STALE_NEGOTIATION");
        await db.query("update clients set broker_id=$1 where id=$2", [ids.b, ref]);
        await rejects(() => command(who, { ...body, expected_revision: 1 }), "42501");
        await rejects(() => load(who, ref), "42501");
        await db.query("update clients set broker_id=$1 where id=$2", [ids[who], ref]);
      }
      const before = await load("b", 2);
      await db.exec("create function public.chain_fixture_fail() returns trigger language plpgsql as $$begin raise exception 'fixture failure'; end$$; create trigger chain_fixture_failure before insert on crm_commercial_chain_events for each row execute function chain_fixture_fail()");
      const key = randomUUID();
      await rejects(() => command("b", { ...payload, proposal_id: 2, lead_id: 2, sale_id: 2, negotiation_id: 2, proposal_revision: 0, expected_revision: 0 }, key), "P0001");
      assert.deepEqual(await load("b", 2), before);
      assert.equal((await db.query("select count(*)::int n from crm_commercial_chain_receipts where request_id=$1", [key])).rows[0].n, 0);
      await db.exec("drop trigger chain_fixture_failure on crm_commercial_chain_events; drop function chain_fixture_fail()");
    });
    await t.test("bounded options signal incomplete coverage", async () => {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids.a]);
      await db.query("insert into leads(id,name,broker_id,origin_type) select n,'Synthetic bounded '||n,$1,'personal' from generate_series(1000,1105) n", [ids.a]);
      const view = await load("a");
      assert.equal(view.leads.length, 100); assert.equal(view.coverage.leads.total, 107); assert.equal(view.coverage.leads.truncated, true);
      assert.equal(view.chain, null); assert.equal(view.events.length, 0);
    });
    await t.test("own mismatches/archive, foreign property and transferred lead cannot create traceable evidence", async () => {
      await db.query("insert into clients(id,name,broker_id) values(99,'Synthetic other client',$1)", [ids.a]);
      let p = await save("a", null, 0, { client_id: 99, property_id: 1, value: "100", status: "aceita" });
      const base = { action: "link", proposal_id: p.id, proposal_revision: p.workflow_revision, expected_revision: 0, lead_id: 1, reason: "Contexto proprio" };
      await rejects(() => command("a", { ...base, sale_id: 1, sale_revision: 2 }), "PT409", "SALE_REFERENCES_MISMATCH");
      p = await save("a", p.id, p.workflow_revision, { archived: true });
      await rejects(() => command("a", { ...base, proposal_revision: p.workflow_revision }), "PT409", "PROPOSAL_ARCHIVED");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids.admin]);
      await db.query("update properties set owner_id=$1,broker_id=$1 where id=1", [ids.b]);
      await rejects(() => load("a", 1), "42501");
      await rejects(() => command("a", { ...payload, expected_revision: chain.revision, sale_revision: 2 }), "42501");
      await db.query("update properties set owner_id=$1,broker_id=$1 where id=1", [ids.a]);
      const linked = (await db.query("select * from crm_commercial_chains where sale_id=1")).rows[0];
      assert.equal((await load("a")).financial.confirmed_linked_sales, 1);
      await db.query("update leads set broker_id=$1 where id=1", [ids.b]);
      assert.equal((await load("a")).financial.confirmed_linked_sales, 0);
      await rejects(() => command("a", { action: "link", proposal_id: linked.proposal_id, proposal_revision: linked.proposal_revision, expected_revision: linked.revision, lead_id: 1, reason: "Transferido" }), "42501");
      await command("a", { action: "unlink", proposal_id: linked.proposal_id, proposal_revision: linked.proposal_revision, expected_revision: linked.revision, reason: "Desvincular apos transferencia" });
    });
  } finally { await db.close(); }
});
