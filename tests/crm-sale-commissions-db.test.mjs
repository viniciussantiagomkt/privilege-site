import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";

const sql = path => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const compiled = ts.transpileModule(sql("lib/crm/sale-commissions.ts"), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2020 } }).outputText;
const helpers = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
const ids = Object.fromEntries(["a", "b", "third", "manager", "admin", "disabled", "visitor"].map((name, i) =>
  [name, `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`]));

test("commission ledger: actual PostgreSQL transactions, existing security helpers and optional approved split", async t => {
  const db = new PGlite();
  async function actor(who, query, params = []) {
    await db.exec(`begin; set local role ${who === "anon" ? "anon" : "authenticated"};`);
    try {
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [ids[who] || ""]);
      const result = (await db.query(query, params)).rows;
      await db.exec("commit"); return result;
    } catch (e) { await db.exec("rollback"); throw e; }
  }
  const command = async (who, value, key = randomUUID()) => (await actor(who,
    "select public.crm_sale_commission_command($1,$2::jsonb) result", [key, JSON.stringify(value)]))[0].result;
  const read = async (who, id = null) => (await actor(who, "select public.crm_sale_commission_read($1,null) result", [id]))[0].result;
  const reject = async (promise, code) => assert.rejects(promise, e => { assert.equal(e.code, code, e.message); return true; });
  let own, sale, otherSale;
  try {
    await db.exec(sql("tests/fixtures/crm-schema-20261019.sql"));
    for (const file of ["20261019165011_crm_private_portfolios_and_transfers.sql", "20261019165034_crm_management_aggregates.sql", "20261019165057_crm_commercial_sale_ownership.sql"])
      await db.exec(sql(`supabase/migrations/${file}`));
    await db.exec("insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic local');");
    for (const [name, id] of Object.entries(ids)) {
      await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${name}@example.invalid`]);
      await db.query("insert into public.user_roles(id,role,disabled_at) values($1,$2,$3)", [id,
        ["manager", "admin", "visitor"].includes(name) ? name : "broker", name === "disabled" ? new Date().toISOString() : null]);
      if (!["manager", "admin", "visitor"].includes(name)) await db.query("insert into brokers(id,name) values($1,$2)", [id, name]);
    }
    for (const [who, n] of [["a", 1], ["b", 2]]) {
      await db.query("insert into clients(id,name,broker_id) values($1,'PRIVATE CLIENT',$2)", [n, ids[who]]);
      await db.query(`insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id,workflow_status,publish_on_site)
        overriding system value values($1,'PRIVATE PROPERTY',$2,'Synthetic','Local','casas','100000',$3,$3,'publicado',false)`, [n, `synthetic-${n}`, ids[who]]);
    }
    const newSale = async (who, n, value = "100000.01") => (await actor(who,
      "insert into sales(broker_id,client_id,property_id,value) values($1,$2,$2,$3::numeric) returning id,revision", [ids[who], n, value]))[0];
    sale = await newSale("a", 1); otherSale = await newSale("b", 2);
    const baseline = (await db.query(`select polname,pg_get_expr(polqual,polrelid) q,pg_get_expr(polwithcheck,polrelid) c
      from pg_policy where polrelid in('public.sales'::regclass,'public.clients'::regclass) order by polname`)).rows;
    await db.exec(sql("supabase/proposed/crm_sale_commissions_v1.sql"));
    const plan = { op: "create", sale_id: String(sale.id), sale_revision: sale.revision, currency: "BRL", total_cents: "10001",
      reason: "Explicit negotiated obligation", installments: [{ cents: "3333", due_date: "2026-12-10" }, { cents: "6668", due_date: "2027-01-10" }] };
    await t.test("creation exact cents, atomic installment sums, no default rate or consent", async () => {
      await reject(command("a", { ...plan, total_cents: "100.01" }), "22023");
      await reject(command("a", { ...plan, total_cents: "10002" }), "22023");
      await reject(command("a", { ...plan, total_cents: "10000002" }), "22023");
      await reject(command("a", { ...plan, total_cents: undefined }), "22023");
      await reject(command("a", { ...plan, partnership_id: randomUUID(), partnership_version: 1 }), "42501");
      assert.equal((await db.query("select count(*)::int n from crm_sale_commissions")).rows[0].n, 0);
      const key = randomUUID(); own = await command("a", plan, key);
      assert.deepEqual(await command("a", plan, key), own);
      await reject(command("a", { ...plan, reason: "changed" }, key), "PT409");
      const [data] = await read("a", own.id);
      assert.equal(data.total_cents, "10001"); assert.equal(data.base_cents, "10000001");
      assert.equal(data.installments.reduce((s, p) => s + BigInt(p.cents), 0n), 10001n);
      assert.equal(data.installments[0].shares[0].cents, "3333");
      assert.equal(helpers.parseCommission(data).total_cents, "10001");
      await reject(command("a", plan), "PT409");
    });
    await t.test("anon, visitor, disabled, cross portfolio valid foreign IDs return 42501", async () => {
      for (const who of ["anon", "visitor", "disabled"]) {
        await reject(read(who), "42501"); await reject(command(who, plan), "42501");
      }
      await reject(command("b", plan), "42501");
      await reject(command("manager", plan), "42501");
      await reject(read("b", own.id), "42501");
      await reject(command("b", { op: "receipt", id: own.id, expected_revision: 1, sale_revision: 1, cents: "1", reason: "foreign valid" }), "42501");
      assert.deepEqual(await actor("b", "select * from crm_sale_commissions"), []);
      assert.deepEqual(await actor("manager", "select * from sales"), []);
      assert.deepEqual(await actor("manager", "select * from clients"), []);
      assert.equal((await read("manager", own.id)).length, 1);
      assert.ok(!JSON.stringify(await read("manager", own.id)).includes("PRIVATE"));
    });
    let i, receipt, payment;
    const current = async () => (await read("a", own.id))[0];
    const apply = async (who, op, extra = {}, key) => {
      const c = await current(); return command(who, { op, id: c.id, expected_revision: c.revision,
        sale_revision: c.sale_revision, reason: "Synthetic manual ledger", ...extra }, key);
    };
    await t.test("independent controller approval requires actual current confirmation", async () => {
      await reject(apply("a", "approve"), "42501");
      await reject(apply("manager", "approve"), "22023");
      await actor("manager", "select crm_review_sale($1,1,'confirmed','Local review')", [sale.id]);
      await apply("manager", "approve");
      i = (await current()).installments[0].id;
    });
    await t.test("partial receipts/payments exact, per installment cap and append-only offsets", async () => {
      receipt = await apply("a", "receipt", { installment_id: i, cents: "2001" });
      await reject(apply("a", "payment", { installment_id: i, cents: "1" }), "42501");
      payment = await apply("manager", "payment", { installment_id: i, cents: "1001" });
      await reject(apply("admin", "payment", { installment_id: i, cents: "1001" }), "22023");
      await reject(apply("a", "receipt", { installment_id: i, cents: "1333" }), "22023");
      await reject(apply("a", "reverse", { reverses_id: receipt.movement_id, cents: "1001" }), "22023");
      await reject(apply("a", "reverse", { reverses_id: payment.movement_id, cents: "1" }), "42501");
      await apply("admin", "reverse", { reverses_id: payment.movement_id, cents: "501" });
      await apply("a", "reverse", { reverses_id: receipt.movement_id, cents: "1000" });
      await reject(apply("a", "reverse", { reverses_id: receipt.movement_id, cents: "1002" }), "22023");
      const [sums] = (await db.query(`select sum(case when kind='receipt' then cents when reverses_id=$1 then -cents else 0 end)::text received,
        sum(case when kind='payment' then cents when reverses_id=$2 then -cents else 0 end)::text paid from crm_sale_commission_movements where commission_id=$3`,
      [receipt.movement_id, payment.movement_id, own.id])).rows;
      assert.deepEqual(sums, { received: "1001", paid: "500" });
      await reject(apply("a", "cancel"), "22023");
    });
    await t.test("stale PT409, replay after later revisions, atomic failed writes", async () => {
      const c = await current();
      const payload = { op: "receipt", id: own.id, expected_revision: c.revision, sale_revision: 1, installment_id: i, cents: "1", reason: "Idempotent cents" };
      const key = randomUUID(), first = await command("a", payload, key);
      await reject(command("a", payload), "PT409");
      await apply("a", "receipt", { installment_id: i, cents: "1" });
      assert.deepEqual(await command("a", payload, key), first);
      await reject(command("a", { ...payload, cents: "2" }, key), "PT409");
      const state = await current();
      await reject(apply("admin", "payment", { installment_id: i, cents: "99999" }), "22023");
      assert.deepEqual(await current(), state);
      await actor("a", "update sales set value=100001 where id=$1", [sale.id]);
      await reject(apply("a", "receipt", { installment_id: i, cents: "1" }), "PT409");
      const original = state.movements.find(m => m.kind === "receipt" && m.cents === "1");
      await apply("a", "reverse", { reverses_id: original.id, cents: "1" });
    });
    await t.test("no direct writes; trigger immutability even owner SQL; unchanged sale/client policies", async () => {
      for (const table of ["crm_sale_commissions", "crm_sale_commission_installments", "crm_sale_commission_shares", "crm_sale_commission_movements", "crm_sale_commission_history"]) {
        const field = table === "crm_sale_commissions" ? "revision" : table === "crm_sale_commission_history" ? "snapshot" : "cents";
        for (const who of ["a", "manager", "anon"]) {
          await reject(actor(who, `delete from ${table}`), "42501");
          await reject(actor(who, `update ${table} set ${field}=${field}`), "42501");
          await reject(actor(who, `insert into ${table} overriding system value select * from ${table}`), "42501");
        }
      }
      await reject(db.query("update crm_sale_commission_movements set reason='edit'"), "42501");
      await reject(db.query("delete from crm_sale_commission_history"), "42501");
      assert.deepEqual((await db.query(`select polname,pg_get_expr(polqual,polrelid) q,pg_get_expr(polwithcheck,polrelid) c
        from pg_policy where polrelid in('public.sales'::regclass,'public.clients'::regclass) order by polname`)).rows, baseline);
    });
    await t.test("full real lifecycle forecast -> approved -> received -> payment recorded -> reversal", async () => {
      const s = await newSale("a", 1), made = await command("a", { ...plan, sale_id: String(s.id) });
      let c = helpers.parseCommission((await read("a", made.id))[0]);
      assert.equal(helpers.commissionProgress(c), "forecast");
      await actor("admin", "select crm_review_sale($1,1,'confirmed','Lifecycle review')", [s.id]);
      await command("admin", { op: "approve", id: made.id, expected_revision: c.revision, sale_revision: 1, reason: "Lifecycle approval" });
      const post = async (op, i, cents, extra = {}) => {
        c = helpers.parseCommission((await read("a", made.id))[0]);
        return command("admin", { op, id: made.id, expected_revision: c.revision, sale_revision: 1,
          reason: "Lifecycle manual entry", installment_id: i, cents, ...extra });
      };
      c = helpers.parseCommission((await read("a", made.id))[0]);
      assert.equal(helpers.commissionProgress(c), "approved");
      for (const i of c.installments) await post("receipt", i.id, i.cents);
      c = helpers.parseCommission((await read("a", made.id))[0]);
      assert.equal(helpers.commissionProgress(c), "received");
      let last;
      for (const i of c.installments) last = await post("payment", i.id, i.cents);
      c = helpers.parseCommission((await read("a", made.id))[0]);
      assert.equal(helpers.commissionProgress(c), "payment_recorded");
      await post("reverse", null, "1", { reverses_id: last.movement_id });
      c = helpers.parseCommission((await read("a", made.id))[0]);
      assert.equal(helpers.commissionProgress(c), "received");
      assert.equal(helpers.commissionBalance(c).paid, "10000");
    });

    // Load the actual parallel module unchanged. Optional path is explicitly local.
    const partnershipPath = process.env.CRM_PARTNERSHIP_SQL || (existsSync("supabase/proposed/crm_partnerships_v1.sql")
      ? "supabase/proposed/crm_partnerships_v1.sql" : "../crm-partnerships-20261203/supabase/proposed/crm_partnerships_v1.sql");
    await db.exec(sql(partnershipPath));
    await db.exec(sql("supabase/proposed/crm_sale_commissions_partnership_bridge_v1.sql"));
    const partnership = randomUUID();
    async function pact(who, action, revision, extra = {}) {
      return (await actor(who, "select crm_partnership_change($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9) result", [extra.id || partnership, action, revision, randomUUID(),
        extra.property || null, extra.partner || null, extra.terms || null, extra.percentage ?? null,
        ["invite", "revise"].includes(action) ? "Synthetic consent" : null] ))[0].result;
    }
    const splitSale = await newSale("a", 1);
    let split;
    await t.test("real approved partnership events; explicit percentages and version lock", async () => {
      await pact("a", "invite", 0, { property: 1, partner: ids.b, terms: "Negotiated split", percentage: "33.33" });
      const create = { ...plan, sale_id: String(splitSale.id), partnership_id: partnership, partnership_version: 1 };
      await reject(command("a", create), "42501");
      await pact("a", "approve", 1); await pact("b", "accept", 2);
      await reject(command("a", create), "42501");
      await pact("manager", "review", 3);
      await reject(command("a", { ...create, partnership_version: 2 }), "PT409");
      await reject(command("b", create), "42501");
      split = await command("a", create);
      const [c] = await read("b", split.id);
      helpers.parseCommission(c);
      assert.equal(c.partnership_version, 1); assert.equal(c.partner_percentage, "33.33");
      const shares = c.installments.flatMap(i => i.shares);
      assert.equal(shares.reduce((s, p) => s + BigInt(p.cents), 0n), 10001n);
      assert.equal(shares.filter(s => s.beneficiary_id === ids.b).reduce((s, p) => s + BigInt(p.cents), 0n), 3333n);
      for (const i of c.installments) assert.equal(i.shares.reduce((s, p) => s + BigInt(p.cents), 0n), BigInt(i.cents));
      await reject(read("third", split.id), "42501");
      assert.deepEqual(await actor("b", "select id from sales where id=$1", [splitSale.id]), []);
      assert.ok(!JSON.stringify(c).includes("PRIVATE"));
    });
    await t.test("each beneficiary exact cap; partner cannot spend or edit others; manager records payments", async () => {
      await actor("manager", "select crm_review_sale($1,1,'confirmed','Synthetic review')", [splitSale.id]);
      await command("manager", { op: "approve", id: split.id, expected_revision: 1, sale_revision: 1, reason: "Reviewed split" });
      let [c] = await read("b", split.id), i = c.installments[0];
      const partnerCents = i.shares.find(s => s.beneficiary_id === ids.b).cents;
      const payload = { op: "receipt", id: split.id, expected_revision: c.revision, sale_revision: 1, reason: "Partner manual receipt", installment_id: i.id, beneficiary_id: ids.b, cents: partnerCents };
      await reject(command("b", { ...payload, beneficiary_id: ids.a }), "42501");
      await command("b", payload);
      [c] = await read("b", split.id);
      await reject(command("b", { ...payload, expected_revision: c.revision, cents: "1" }), "22023");
      await reject(command("b", { ...payload, expected_revision: c.revision, op: "payment" }), "42501");
      await command("manager", { ...payload, expected_revision: c.revision, op: "payment" });
      [c] = await read("a", split.id);
      assert.equal(c.movements.length, 2); assert.equal(c.movements[1].beneficiary_id, ids.b);
    });
    await t.test("new accepted version cannot rewrite posted splits or create a plan against obsolete version", async () => {
      await pact("a", "revise", 4, { terms: "New negotiated terms", percentage: "50.00" });
      await pact("a", "approve", 5); await pact("b", "accept", 6); await pact("admin", "review", 7);
      const fresh = await newSale("a", 1);
      await reject(command("a", { ...plan, sale_id: String(fresh.id), partnership_id: partnership, partnership_version: 1 }), "PT409");
      const old = (await read("b", split.id))[0];
      assert.equal(old.partnership_version, 1); assert.equal(old.partner_percentage, "33.33");
      await reject(command("a", { ...plan, op: "revise", id: split.id, expected_revision: old.revision,
        partnership_id: partnership, partnership_version: 2 }), "22023");
    });
    await t.test("revocation stops new plans, keeps historical participant financial ledger", async () => {
      await pact("a", "revoke", 8);
      const fresh = await newSale("a", 1);
      await reject(command("a", { ...plan, sale_id: String(fresh.id), partnership_id: partnership, partnership_version: 1 }), "42501");
      assert.equal((await read("b", split.id))[0].partnership_version, 1);
      assert.equal((await read("manager", split.id)).length, 1);
    });
    await t.test("null percentage never defaults, even when bilateral nonfinancial agreement is active", async () => {
      const id = randomUUID();
      await pact("a", "invite", 0, { id, property: 1, partner: ids.third, terms: "No financial percentage" });
      await pact("a", "approve", 1, { id }); await pact("third", "accept", 2, { id });
      const fresh = await newSale("a", 1);
      await reject(command("a", { ...plan, sale_id: String(fresh.id), partnership_id: id, partnership_version: 1 }), "22023");
    });
    await t.test("half-cent splits use cumulative half-up, preserve every cent and reject foreign installments", async () => {
      const id = randomUUID();
      await pact("a", "invite", 0, { id, property: 1, partner: ids.b, terms: "Exact cent rounding", percentage: "50.00" });
      await pact("a", "approve", 1, { id }); await pact("b", "accept", 2, { id }); await pact("admin", "review", 3, { id });
      const fresh = await newSale("a", 1);
      const made = await command("a", { ...plan, sale_id: String(fresh.id), total_cents: "3", partnership_id: id, partnership_version: 1,
        installments: [1, 2, 3].map(n => ({ cents: "1", due_date: `2027-01-0${n}` })) });
      const c = helpers.parseCommission((await read("b", made.id))[0]);
      assert.deepEqual(c.installments.map(i => i.shares.find(s => s.beneficiary_id === ids.b).cents), ["1", "0", "1"]);
      await actor("admin", "select crm_review_sale($1,1,'confirmed','Rounding review')", [fresh.id]);
      await command("admin", { op: "approve", id: made.id, expected_revision: 1, sale_revision: 1, reason: "Approve cent shares" });
      await reject(command("a", { op: "receipt", id: made.id, expected_revision: 2, sale_revision: 1,
        installment_id: (await read("a", own.id))[0].installments[0].id, cents: "1", reason: "Foreign valid installment" }), "42501");
      await reject(command("b", { op: "receipt", id: made.id, expected_revision: 2, sale_revision: 1,
        installment_id: c.installments[1].id, beneficiary_id: ids.b, cents: "1", reason: "Zero share has no cash rights" }), "22023");
    });
    await t.test("revision and cancellation retain old installments and immutable negotiated history", async () => {
      const fresh = await newSale("b", 2);
      const c = await command("b", { ...plan, sale_id: String(fresh.id) });
      await command("b", { ...plan, op: "revise", id: c.id, expected_revision: 1, total_cents: "200", installments: [{ cents: "200", due_date: "2027-01-01" }] });
      assert.equal((await db.query("select count(*)::int n from crm_sale_commission_installments where commission_id=$1", [c.id])).rows[0].n, 3);
      await command("b", { op: "cancel", id: c.id, expected_revision: 2, reason: "Cancelled without deleting" });
      assert.equal((await read("b", c.id))[0].status, "cancelled");
      assert.equal((await read("b", c.id))[0].history.length, 3);
    });
    await t.test("bounded history reserves full reconciliation capacity instead of trapping posted balances", async () => {
      const s = await newSale("a", 1), c = await command("a", { ...plan, sale_id: String(s.id) });
      await actor("admin", "select crm_review_sale($1,1,'confirmed','Capacity review')", [s.id]);
      await command("admin", { op: "approve", id: c.id, expected_revision: 1, sale_revision: 1, reason: "Capacity test" });
      const i = (await read("a", c.id))[0].installments[0].id;
      const originals = []; let revision = 2;
      for (let n = 0; n < 498; n++) {
        const cents = n === 0 ? "500" : "1";
        const posted = await command("a", { op: "receipt", id: c.id, expected_revision: revision++, sale_revision: 1,
          installment_id: i, cents, reason: "Bounded real transaction" });
        originals.push({ id: posted.movement_id, cents });
      }
      await reject(command("a", { op: "receipt", id: c.id, expected_revision: revision, sale_revision: 1,
        installment_id: i, cents: "1", reason: "No unbounded posting" }), "54000");
      await reject(command("a", { op: "reverse", id: c.id, expected_revision: revision,
        reverses_id: originals[0].id, cents: "1", reason: "Capacity requires full remainder" }), "22023");
      for (const m of originals) await command("a", { op: "reverse", id: c.id, expected_revision: revision++,
        reverses_id: m.id, cents: m.cents, reason: "Reconcile remaining original" });
      await command("a", { op: "cancel", id: c.id, expected_revision: revision, reason: "Fully reconciled" });
      const final = helpers.parseCommission((await read("a", c.id))[0]);
      assert.equal(final.revision, 999); assert.equal(final.history.length, 999);
      assert.equal(helpers.commissionBalance(final).received, "0"); assert.equal(final.status, "cancelled");
    });
    assert.ok(otherSale.id);
  } finally { await db.close(); }
});
