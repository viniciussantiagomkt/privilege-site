import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync("lib/crm/sale-commissions.ts", "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2020 } }).outputText;
const ledger = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);

test("commission money uses exact decimal strings and no implicit rounding or rate", () => {
  for (const [value, expected] of [["0,01", "1"], ["0.29", "29"], ["100.01", "10001"], ["999999999999.99", "99999999999999"]])
    assert.equal(ledger.commissionCents(value), expected);
  for (const value of ["0", "-1", "0.001", "1e3", "1.000,00", "", "1000000000000", "NaN", "Infinity"])
    assert.throws(() => ledger.commissionCents(value));
  assert.equal(ledger.commissionMoney("99999999999999"), "R$ 999.999.999.999,99");
});

test("named business conflicts are PT409; no explicit native serialization exception", () => {
  for (const path of ["supabase/proposed/crm_sale_commissions_v1.sql", "supabase/proposed/crm_sale_commissions_partnership_bridge_v1.sql"]) {
    const sql = readFileSync(path, "utf8");
    assert.doesNotMatch(sql, /errcode\s*=\s*'40001'/i);
    assert.match(sql, /errcode\s*=\s*'PT409'/);
    assert.doesNotMatch(sql, /alter\s+(?:table\s+public\.(?:sales|clients)|policy|role)/i);
  }
});

test("RPC failure and malformed success are fail closed, never a local estimated ledger", async () => {
  // Unit-only transport boundary. Database authorization is independently tested in PGlite.
  const denied = { rpc: async () => ({ data: null, error: { message: "Denied", code: "42501" } }) };
  await assert.rejects(ledger.readSaleCommissions(denied), e => e.rolledBack && e.code === "42501");
  await assert.rejects(ledger.writeSaleCommission(denied, "key", { op: "create", reason: "test" }));
  for (const data of [null, {}, [{ total_cents: 0.1 }]])
    await assert.rejects(ledger.readSaleCommissions({ rpc: async () => ({ data, error: null }) }));
  const unknown = new ledger.CommissionRpcError("Network failed");
  assert.equal(unknown.rolledBack, false);
  assert.equal(new ledger.CommissionRpcError("Revision changed", "PT409").rolledBack, true);
});

test("UI uses only ledger RPCs, explicit shares, retry identity, no fallback success", () => {
  const ui = readFileSync("components/crm/SaleCommissions.tsx", "utf8");
  assert.doesNotMatch(ui, /\.from\("crm_sale_commission/);
  assert.match(ui, /pending \|\|/);
  assert.match(ui, /key=\{`\$\{userId\}:\$\{role\}`\}/);
  assert.match(ui, /beneficiary_id: f.get\("beneficiary"\)/);
  assert.doesNotMatch(ui, /commissionEstimate|localStorage|fetch\(/);
});
