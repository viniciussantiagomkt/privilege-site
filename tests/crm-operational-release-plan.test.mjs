import test from "node:test";
import assert from "node:assert/strict";
import { verifyRecoverySnapshot, verifyRecoveryFiles, CATEGORIES, PROJECT } from "../scripts/crm-operational-release-plan.mjs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
const versions = Array.from({ length: 26 }, (_, n) => ({ version: String(20260101000000 + n), name: `synthetic_${n}` }));
function fixture() {
  return { project: PROJECT, contract_version: 3,
    fingerprint: { algorithm_version: "crm-recovery-catalog-v2", categories: Object.fromEntries(CATEGORIES.map(k => [k, { count: k === "columns" ? 811 : 1, md5: "a".repeat(32) }])) },
    indexes: { algorithm_version: "crm-recovery-indexes-v1", items: Array.from({ length: 274 }, (_, n) => ({ name: `synthetic_${n}`, valid: true, ready: true, live: true, owner: "synthetic", definition: `definition_${n}` })) },
    platform: { snapshot_version: 2, crm_history: versions, auth_history: ["00", ...Array.from({ length: 83 }, (_, n) => String(20250101000000 + n)), "20261116120000"], roles: [{ name: "synthetic" }], memberships: [], storage_history: Array.from({ length: 82 }, (_, n) => ({ id: n, name: n === 81 ? "s3-multipart-uploads-parts-index" : `synthetic_${n}`, hash: n === 81 ? "ffc7c8ec576435de8231e5d2f5b3f76679fde502" : "a".repeat(40) })) } };
}
test("offline recovery contract accepts equality, never substitutes counts for definitions", () => {
  const before = fixture(); assert.equal(verifyRecoverySnapshot(before, structuredClone(before), versions).status, "PASS");
  for (const mutate of [
    s => s.platform.crm_history.pop(), s => s.platform.auth_history[0] = "20990101000000", s => s.platform.auth_history.pop(),
    s => s.platform.auth_history[0] = "0", s => s.platform.auth_history[0] = "000", s => s.platform.auth_history[1] = "00",
    s => s.platform.storage_history[3].hash = "b".repeat(40), s => s.platform.roles[0].bypassrls = true,
    s => s.platform.memberships.push({ member: "unexpected" }), s => s.indexes.items[10].definition = "changed", s => s.indexes.items[10].ready = false,
    s => s.fingerprint.categories.table_grants.md5 = "b".repeat(32), s => delete s.fingerprint.categories.views,
    s => s.fingerprint.categories.extra = { count: 1, md5: "a".repeat(32) }, s => s.project = "wrong", s => s.fingerprint.algorithm_version = "crm-recovery-catalog-v1",
  ]) { const after = structuredClone(before); mutate(after); assert.throws(() => verifyRecoverySnapshot(before, after, versions)); }
});
test("raw baseline hash accepts uppercase hex without accepting different bytes", async () => {
 const root=await mkdtemp(join(tmpdir(),"crm-recovery-hash-"));
 const file=join(root,"synthetic.json"), bytes=JSON.stringify(fixture());
 await writeFile(file,bytes);
 const hash=createHash("sha256").update(bytes).digest("hex");
 assert.equal((await verifyRecoveryFiles(file,hash.toUpperCase(),file,versions)).status,"PASS");
 await assert.rejects(verifyRecoveryFiles(file,"f".repeat(64),file,versions),/SHA-256 mismatch/);
});
