import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import Module from "node:module";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
const read = file => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const require = createRequire(import.meta.url);
const mod = new Module("financials"); mod.require = require;
mod._compile(ts.transpileModule(read("lib/crm/campaign-financials.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, "financials");
test("financial monetary presentation uses exact large integers and half-up rounding", () => {
  const { decimalBRL } = mod.exports;
  assert.equal(decimalBRL(null), "Indisponivel");
  assert.equal(decimalBRL("1999999", 6), "R$ 2,00");
  assert.equal(decimalBRL("12.345", 0), "R$ 12,35");
  assert.equal(decimalBRL("99999999999999999999999999999999", 2), "R$ 999.999.999.999.999.999.999.999.999.999,99");
  assert.throws(() => decimalBRL("NaN"));
});

test("campaign finance: real SQL cohort, cost coverage, confirmed sales, ledger and portfolio denial", async () => {
  const db = new PGlite();
  const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222", G = "33333333-3333-4333-8333-333333333333";
  const report = async (actor, campaign = 1) => {
    await db.exec(`begin; set local role ${actor ? "authenticated" : "anon"}`);
    try {
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor || ""]);
      const value = (await db.query("select public.crm_campaign_financial_report($1,'2026-12-01','2026-12-07') r", [campaign])).rows[0].r;
      await db.exec("commit"); return value;
    } catch (error) { await db.exec("rollback"); throw error; }
  };
  try {
    await db.exec(read("tests/fixtures/crm-schema-20261019.sql"));
    await db.exec("create role service_role nologin");
    for (const file of readdirSync("supabase/migrations").filter(f => f >= "20261019").sort()) await db.exec(read(`supabase/migrations/${file}`));
    for (const [id, role] of [[A, "broker"], [B, "broker"], [G, "manager"]]) {
      await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${role}-${id}@example.invalid`]);
      await db.query("insert into user_roles(id,role) values($1,$2)", [id, role]);
      await db.query("insert into brokers(id,name,active) values($1,$2,true)", [id, role]);
    }
    await db.exec("insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic finance')");
    await db.query("insert into clients(id,name,broker_id) values(1,'Synthetic finance',$1)", [A]);
    await db.query("insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id) overriding system value values(1,'Synthetic finance','hml-finance','Synthetic','Synthetic','casas','500000',$1,$1)", [A]);
    await db.query("insert into leads(id,name,broker_id,origin_type,created_at) values(1,'Synthetic finance',$1,'personal','2026-12-03')", [A]);
    await db.query("insert into proposals(id,broker_id,client_id,property_id,value,status) values(1,$1,1,1,500000,'aceita')", [A]);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [A]);
    await db.query("insert into sales(id,broker_id,client_id,property_id,value) values(1,$1,1,1,500000)", [A]);
    await db.query("select set_config('request.jwt.claim.sub','',false)");
    for (const file of ["crm_partnerships_v1.sql", "crm_sale_commissions_v1.sql", "crm_proposal_workflow_v1.sql", "crm_commercial_chain_v1.sql", "crm_campaign_financials_v1.sql"]) await db.exec(read(`supabase/proposed/${file}`));
    await db.query("insert into crm_campaigns(id,owner_id,scope,name,platform,objective,entry_channel,routing,destination_broker_id,external_account_id,external_campaign_id) overriding system value values(1,$1,'personal','HML finance','meta','leads','native_form','broker',$1,'101','201')", [A]);
    await db.exec("insert into crm_lead_attributions(lead_id,campaign_id,campaign_name,platform,routing_result) values(1,1,'HML finance','meta','personal')");
    await assert.rejects(report(null), { code: "42501" });
    await assert.rejects(report(B), { code: "42501" });
    await assert.rejects(report(G), { code: "42501" });
    let result = await report(A);
    assert.equal(result.cohort_leads, 1); assert.equal(result.cpl, null); assert.equal(result.roas_recorded_commissions, null);
    await db.query("insert into crm_ad_accounts(id,owner_id,scope,provider,external_id,name,currency,last_success_at,last_period_start,last_period_end) values('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',$1,'personal','meta','101','HML','BRL',now(),'2026-12-01','2026-12-07')", [A]);
    await db.exec("insert into crm_ad_campaigns values('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','201','HML','ACTIVE',true,now()); insert into crm_ad_daily values('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','201','2026-12-03',100000000,1000,50,null,'[]')");
    result = await report(A); assert.equal(result.cpl, "100.00"); assert.equal(result.cac, null);
    await db.query("insert into crm_commercial_chains(proposal_id,owner_id,lead_id,sale_id,proposal_revision,sale_revision,revision) values(1,$1,1,1,0,1,1)", [A]);
    await db.exec("update sale_confirmations set status='confirmed' where sale_id=1 and revision=1");
    result = await report(A); assert.equal(result.confirmed_sales, 1); assert.equal(result.cac, "100.00"); assert.equal(result.roas_recorded_commissions, null);
    await db.query("insert into crm_sale_commissions(id,sale_id,owner_id,beneficiary_id,currency,total_cents,base_cents,sale_revision,status) values('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',1,$1,$1,'BRL',100000,50000000,1,'approved')", [A]);
    await db.exec("insert into crm_sale_commission_installments values('cccccccc-cccc-4ccc-8ccc-cccccccccccc','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',1,1,'2026-12-30',100000)");
    await db.query("insert into crm_sale_commission_movements(id,commission_id,installment_id,beneficiary_id,kind,cents,actor_id,reason) values('dddddddd-dddd-4ddd-8ddd-dddddddddddd','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc',$1,'receipt',60000,$1,'HML')", [A]);
    result = await report(A); assert.equal(result.roas_recorded_commissions, "6.0000"); assert.equal(result.net_recorded_receipts_cents, "60000");
    await db.query("insert into crm_sale_commission_movements(commission_id,installment_id,beneficiary_id,kind,cents,reverses_id,actor_id,reason) values('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc',$1,'reversal',10000,'dddddddd-dddd-4ddd-8ddd-dddddddddddd',$1,'HML reversal')", [A]);
    assert.equal((await report(A)).roas_recorded_commissions, "5.0000");
    const financialHistory=(await db.query('select * from crm_sale_commission_movements order by id')).rows;
    await db.exec('update leads set deleted_at=now() where id=1');
    result=await report(A);
    assert.equal(result.cohort_leads,1); assert.equal(result.cpl,'100.00');
    assert.equal(result.confirmed_sales,0); assert.equal(result.unverified_sales_excluded,1);
    assert.equal(result.cac,null); assert.equal(result.roas_recorded_commissions,null);
    assert.deepEqual((await db.query('select * from crm_sale_commission_movements order by id')).rows,financialHistory);
    await db.exec('update leads set deleted_at=null where id=1');
    assert.equal((await report(A)).roas_recorded_commissions,'5.0000');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [A]);
    await db.exec("update proposals set status='cancelada' where id=1");
    await db.query("select set_config('request.jwt.claim.sub','',false)");
    result = await report(A); assert.equal(result.unverified_sales_excluded, 1); assert.equal(result.cac, null); assert.equal(result.roas_recorded_commissions, null);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [A]);
    await db.exec("update proposals set status='aceita' where id=1");
    await db.query("select set_config('request.jwt.claim.sub','',false)");
    await db.exec("update crm_commercial_chains set proposal_revision=(select workflow_revision from proposals where id=1) where proposal_id=1");
    await db.query("insert into crm_campaigns(id,owner_id,scope,name,platform,objective,entry_channel,routing,destination_broker_id,external_account_id,external_campaign_id) overriding system value values(2,$1,'personal','Ambiguous','meta','leads','native_form','broker',$1,'101','201')", [A]);
    assert.equal((await report(A)).cpl, null);
    await db.exec("insert into crm_lead_attributions(lead_id,campaign_id,campaign_name,platform,routing_result) values(1,2,'Ambiguous','meta','personal')");
    result = await report(A); assert.equal(result.ambiguous_sales_excluded, 1); assert.equal(result.confirmed_sales, 0); assert.equal(result.cac, null);
    assert.ok(!JSON.stringify(result).includes("Synthetic finance"));
  } finally { await db.close(); }
});
