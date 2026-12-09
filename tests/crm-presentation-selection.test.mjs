import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import ts from "typescript";

const file = new URL("../lib/crm/presentation-selection.ts", import.meta.url);
const loaded = new Module(file.pathname);
loaded._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, file.pathname);
const { presentationSelection, presentationMaterials } = loaded.exports;

test("selection preserves primary property and deduplicates without mutating draft", () => {
  const draft = [3, 1, 3];
  assert.deepEqual(presentationSelection(draft, [1, 3]), [3, 1]);
  assert.deepEqual(draft, [3, 1, 3]);
});
test("selection enforces backend bounds", () => {
  assert.throws(() => presentationSelection([], []));
  const ids = Array.from({ length: 12 }, (_, i) => i + 1);
  assert.deepEqual(presentationSelection(ids, ids), ids);
  assert.throws(() => presentationSelection([...ids, 13], [...ids, 13]));
});
test("lost ownership, removed rows and invalid identifiers fail closed", () => {
  for (const ids of [[1, 2], [0], [-1], [NaN], [1.5], [Infinity]])
    assert.throws(() => presentationSelection(ids, [1]));
  assert.throws(() => presentationSelection([1], []));
});
test("materials from multiple properties are unique and removed relations disappear", () => {
  const shared = { id: 4 }, first = { id: 5 }, second = { id: 6 };
  assert.deepEqual(presentationMaterials([[shared, first], [shared, second]]), [shared, first, second]);
  assert.deepEqual(presentationMaterials([[shared, second]]), [shared, second]);
  assert.deepEqual(presentationMaterials([]), []);
});
test("composer wiring retains array API and guards unavailable data and identity", () => {
  const source = fs.readFileSync(new URL("../components/crm/ShareComposer.tsx", import.meta.url), "utf8");
  assert.match(source, /property_ids: validatedIds/);
  assert.match(source, /if \(unavailable \|\| selectionError\) return/);
  assert.match(source, /key=\{`\$\{ctx.userId\}:\$\{ctx.role\}`\}/);
  assert.match(source, /selectedAssets.filter\(assetId => allowed.some/);
  assert.match(source, /assetsForProperty/);
});
