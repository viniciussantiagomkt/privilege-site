import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import ts from "typescript";

const file = "supabase/functions/_shared/presentation-media.ts";
const mod = new Module(file);
mod._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, file);

test("denied presentation RPC stops Edge media before privileged Storage access", async () => {
  const calls = [];
  const response = await mod.exports.presentationMedia(new Request(
    "https://preview.example.invalid/media?token=00000000-0000-4000-8000-000000000001&property=1&image=0",
  ), { url: "https://staging.example.invalid", publicKey: "sb_publishable_synthetic", storageKey: "synthetic-never-sent" }, async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.apikey, "sb_publishable_synthetic");
    assert.equal(JSON.stringify(options).includes("synthetic-never-sent"), false);
    return new Response(JSON.stringify({ code: "42501" }), { status: 403 });
  });
  assert.equal(response.status, 503);
  assert.deepEqual(calls, ["https://staging.example.invalid/rest/v1/rpc/crm_public_presentation"]);
  assert.equal(await response.text(), "");
});
