import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import ts from "typescript";
import { resolvePreviewMediaPolicy } from "../lib/preview-media-build.mjs";
function compile(file) {
  const m = new Module(file);
  m._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
  return m.exports;
}
const { operationalRouteBlocked } = compile("lib/crm/release-scope.ts");
const { previewTables } = compile("lib/crm/preview-policy.ts");
const branch = "codex/crm-preview-minimal-gate-20261126";
test("candidate rejects business, APIs and nested direct URLs even with scope enabled", () => {
  const env={VERCEL_GIT_COMMIT_REF:branch,VERCEL_ENV:"preview",CRM_OPERATIONAL_SCOPE:"daily-operations"};
  for(const path of ["/admin/negocios","/admin/negocios/","/admin/negocios/1","/api/proposals","/api/presentation-open","/admin/equipe"])
    assert.equal(operationalRouteBlocked(path,env),true,path);
  for(const path of ["/admin","/admin/meu-trabalho","/admin/contatos","/admin/agenda","/admin/imoveis","/admin/leads"])
    assert.equal(operationalRouteBlocked(path,env),false,path);
  assert.equal(operationalRouteBlocked("/admin",{...env,CRM_OPERATIONAL_SCOPE:undefined}),true);
  assert.equal(operationalRouteBlocked("/admin",{...env,VERCEL_ENV:"production"}),true);
});
test("restricted data plans never request business tables, normal operation unchanged", () => {
  const tables=["clients","properties","proposals","negotiations","sales","sale_confirmations","tasks"];
  assert.deepEqual(previewTables(tables,true),["clients","properties","tasks"]);
  assert.deepEqual(previewTables(tables,false),tables);
  assert.equal(resolvePreviewMediaPolicy({VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:branch}),"isolated");
  assert.throws(()=>resolvePreviewMediaPolicy({VERCEL_ENV:"production",VERCEL_GIT_COMMIT_REF:branch}));
  assert.equal(JSON.parse(fs.readFileSync("vercel.json","utf8")).git.deploymentEnabled[branch],false);
});
test("restricted property form preserves address fields without upload/link inputs", async () => {
  const old=process.env.PRIVILEGE_CRM_RELEASE_POLICY;
  process.env.PRIVILEGE_CRM_RELEASE_POLICY="restricted";
  try {
    const { renderMediaFixtures }=await import("./helpers/render-preview-media.mjs");
    const html=(await renderMediaFixtures("isolated")).form;
    assert.ok(html.includes("Alteração de mídia indisponível"));
    assert.ok(!html.includes('type="file"'));
    assert.ok(!html.includes("URLs das imagens, uma por linha"));
    assert.ok(html.includes("Latitude"));
    assert.ok(html.includes("Longitude"));
  } finally {
    if(old===undefined) delete process.env.PRIVILEGE_CRM_RELEASE_POLICY;
    else process.env.PRIVILEGE_CRM_RELEASE_POLICY=old;
  }
});
