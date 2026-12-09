import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import ts from "typescript";
import { demoData } from "./fixtures/operational-demo-data.mjs";
function compile(file, deps={}) { const m=new Module(file);m.require=n=>deps[n]||Module.createRequire(import.meta.url)(n);m._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);return m.exports; }
const ops=compile("lib/crm/operations.ts",{"../property-filters":compile("lib/property-filters.ts")});
const rows=demoData().properties;
test("lower and upper price limits combine without treating missing price as zero",()=>{
 assert.deepEqual(ops.filterPortfolio(rows,{...ops.EMPTY_PORTFOLIO_FILTERS,minPrice:"600000",maxPrice:"900000"}).map(p=>p.id),[2]);
 assert.equal(ops.filterPortfolio(rows,{...ops.EMPTY_PORTFOLIO_FILTERS,minPrice:"0"}).some(p=>p.id===3),false);
});
test("inverted and nonfinite budgets fail closed rather than widening results",()=>{
 for(const [minPrice,maxPrice] of [["900000","600000"],["Infinity",""],["-1",""],["","NaN"]]){
  const f={...ops.EMPTY_PORTFOLIO_FILTERS,minPrice,maxPrice};assert.equal(ops.portfolioBudgetValid(f),false);assert.deepEqual(ops.filterPortfolio(rows,f),[]);
 }
});
test("clearing budgets restores supplied rows and does not fetch another portfolio",()=>{
 const supplied=rows.slice(0,2);assert.deepEqual(ops.filterPortfolio(supplied,{...ops.EMPTY_PORTFOLIO_FILTERS}),supplied);assert.equal(ops.EMPTY_PORTFOLIO_FILTERS.minPrice,"");
});
