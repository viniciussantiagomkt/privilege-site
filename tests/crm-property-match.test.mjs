import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import ts from "typescript";

function compile(file, deps = {}) {
  const m = new Module(file);
  m.require = name => deps[name] || Module.createRequire(import.meta.url)(name);
  m._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports;
}
const property = compile("lib/property-filters.ts");
const ops = compile("lib/crm/operations.ts", { "../property-filters": property });
const match = compile("lib/crm/property-match.ts", {
  "./operations": ops, "./quick-service": compile("lib/crm/quick-service.ts"), "../property-filters": property,
});
const client = (id, broker_id, interest_profile, contact_type = "cliente") => ({ id, broker_id, interest_profile, contact_type });
const profile = { city: "Recife", property_type: "casa", budget_min: "100000.01", budget_max: "200000.99", bedrooms: 5 };
const rows = [client(1, "a", profile), client(2, "b", profile), client(3, "a", profile, "proprietario"), client(4, "a", {}), client(5, "a", profile, "ambos")];

test("only own loaded buyer/both profiles are selectable, including after identity loss/change", () => {
  assert.deepEqual(match.propertyMatchClients(rows, "a").map(c => c.id), [1, 5]);
  assert.deepEqual(match.propertyMatchClients(rows, ""), []);
  for (const [user, id] of [["a", 2], ["b", 1], ["", 1], ["a", 3], ["a", 999]])
    assert.throws(() => match.propertyMatchFilters(rows, user, id));
  assert.throws(() => match.propertyMatchFilters([], "a", 1));
});
test("profile replaces filters without mutating profile or calculating money", () => {
  const before = structuredClone(rows);
  assert.deepEqual(match.propertyMatchFilters(rows, "a", 1), {
    city: "Recife", category: "Casas", minPrice: "100000.01", maxPrice: "200000.99", bedrooms: "5", available: false,
  });
  assert.deepEqual(rows, before);
});
test("existing exact validation rejects malformed and inverted budgets", () => {
  for (const p of [{ budget_max: "1e6" }, { budget_max: "1,23" }, { budget_max: "-1" }, { budget_min: "200.01", budget_max: "200.00" }, { bedrooms: 31 }, { financing: "yes" }])
    assert.throws(() => match.propertyMatchFilters([client(1, "a", p)], "a", 1));
});
test("known category mappings only; no price-based financing/MCMV or rental inference", () => {
  for (const [type, category] of [["apartamento", "Apartamentos"], ["condominio", "Condomínios"], ["terreno", "Terrenos"], ["comercial", ""], ["outro", ""]]) {
    const result = match.propertyMatchFilters([client(1, "a", { property_type: type, budget_max: "100000", purpose: "aluguel", financing: true })], "a", 1);
    assert.equal(result.category, category);
    assert.equal(result.maxPrice, "100000");
  }
  assert.throws(() => match.propertyMatchFilters([client(1, "a", { financing: true, purpose: "aluguel" })], "a", 1));
});
test("existing filter consumes mapped criteria using supplied rows only and excludes unknown prices", () => {
  const f = match.propertyMatchFilters(rows, "a", 1);
  const p = { id: 1, city: "Recife", category: "casas", bedrooms: 5, price: "150000", status: "ativo" };
  assert.deepEqual(ops.filterPortfolio([p, { ...p, id: 2, price: "Sob consulta" }, { ...p, id: 3, deleted_at: "today" }], f).map(p => p.id), [1]);
  assert.deepEqual(ops.filterPortfolio([], f), []);
});
test("UI guards unavailable data and retains no private selection or parallel query", () => {
  const source = fs.readFileSync("components/crm/PortfolioTools.tsx", "utf8");
  for (const guard of ["ctx.loading", "ctx.refreshing", "ctx.errors.session", "ctx.errors.clients", "ctx.errors.properties"]) assert.ok(source.includes(guard));
  assert.match(source, /select value="" disabled=/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|supabase|fetch\(|useState/);
  assert.match(source, /somente registros carregados/);
});
