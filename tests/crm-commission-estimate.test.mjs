import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import ts from "typescript";

const m = new Module("commission-estimate");
m._compile(ts.transpileModule(fs.readFileSync("lib/crm/commission-estimate.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, "commission-estimate");
const { estimateUnits, estimateMoney, commissionEstimate, ownEstimateProposal } = m.exports;

test("currency display preserves the final cent even at the safe integer boundary", () => {
  assert.match(estimateMoney(Number.MAX_SAFE_INTEGER), /90\.071\.992\.547\.409,91$/);
  assert.match(estimateMoney(1), /0,01$/);
  assert.match(estimateMoney(0), /0,00$/);
  for (const cents of [-1, 0.1, NaN, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => estimateMoney(cents));
});

test("decimal parsing preserves cents and rejects invalid or unsafe values", () => {
  assert.equal(estimateUnits(" 12,34 "), 1234);
  assert.equal(estimateUnits("0"), 0);
  assert.equal(estimateUnits("90071992547409.91"), Number.MAX_SAFE_INTEGER);
  for (const value of ["", " ", "-1", "NaN", "Infinity", "1e3", "1.234", "1,000.00", "90071992547409.92"])
    assert.throws(() => estimateUnits(value), value);
});

test("requires explicit percentages within inclusive 0 to 100", () => {
  for (const rate of ["", "-0.01", "100.01", "NaN", "1e1", "0.001"])
    for (const position of [1, 2]) {
      const args = ["100", "5", "50"];
      args[position] = rate;
      assert.throws(() => commissionEstimate(...args));
    }
  assert.deepEqual(commissionEstimate("0", "100", "100"), { priceCents: 0, totalCents: 0, partnerCents: 0, ownCents: 0 });
  assert.equal(commissionEstimate("100", "0", "100").totalCents, 0);
  assert.equal(commissionEstimate("100", "100", "0").ownCents, 10000);
  assert.equal(commissionEstimate("100", "100", "100").partnerCents, 10000);
});

test("rounds half up and assigns the remainder so shares always sum to total", () => {
  assert.deepEqual(commissionEstimate("0.01", "50", "50"), { priceCents: 1, totalCents: 1, partnerCents: 1, ownCents: 0 });
  assert.deepEqual(commissionEstimate("250000", "6", "30"), { priceCents: 25000000, totalCents: 1500000, partnerCents: 450000, ownCents: 1050000 });
  for (const price of ["0.01", "12.31", "999.99", "90071992547409.91"])
    for (const rate of ["0", "0.01", "33.33", "50", "99.99", "100"])
      for (const split of ["0", "33.33", "50", "100"]) {
        const r = commissionEstimate(price, rate, split);
        assert.equal(r.partnerCents + r.ownCents, r.totalCents);
        for (const value of Object.values(r)) assert.ok(Number.isSafeInteger(value) && value >= 0);
      }
});

test("eligibility requires own known priced proposal and own client with loaded property", () => {
  const proposal = { id: 1, broker_id: "a", client_id: 2, property_id: 3, value: 0 };
  const data = { proposals: [proposal], clients: [{ id: 2, broker_id: "a" }], properties: [{ id: 3 }] };
  assert.equal(ownEstimateProposal(data, "a", 1), proposal);
  for (const user of ["", "b"]) assert.equal(ownEstimateProposal(data, user, 1), undefined);
  assert.equal(ownEstimateProposal(data, "a", 99), undefined);
  for (const patch of [{ clients: [] }, { properties: [] }, { clients: [{ id: 2, broker_id: "b" }] }])
    assert.equal(ownEstimateProposal({ ...data, ...patch }, "a", 1), undefined);
  for (const value of [null, undefined, -1, NaN, Infinity, 0.001, Number.MAX_SAFE_INTEGER])
    assert.equal(ownEstimateProposal({ ...data, proposals: [{ ...proposal, value }] }, "a", 1), undefined);
});

test("UI is memory only and Deals keeps session, loading and access gates", () => {
  const ui = fs.readFileSync("components/crm/CommercialEstimate.tsx", "utf8");
  const deals = fs.readFileSync("components/crm/Deals.tsx", "utf8");
  assert.match(ui, /Estimativa não salva/);
  assert.match(ui, /não de recebimentos reais/);
  assert.doesNotMatch(ui, /supabase|fetch\(|localStorage|sessionStorage|upload/i);
  assert.match(deals, /estimateSelection\?\.session === estimateSession/);
  assert.match(deals, /followupReady && ownEstimateProposal/);
  assert.match(deals, /key=\{`\$\{estimateSession\}:\$\{estimate.id\}:\$\{estimate.value\}`\}/);
  assert.match(deals, /followupReady && ownFollowupProposal/);
});
