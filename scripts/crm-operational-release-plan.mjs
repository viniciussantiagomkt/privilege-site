// Offline plan only: no network, SQL execution, deployment or credentials.
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
export const PROJECT = "sdpqphiooiuglywcmkxv";
export const RELEASE_FILES = [
  "crm_partnerships_v1.sql", "crm_closing_cases_v1.sql", "crm_sale_commissions_v1.sql", "crm_proposal_workflow_v1.sql",
  "crm_sale_commissions_partnership_bridge_v1.sql", "crm_commercial_module_links_v1.sql", "crm_closing_milestones_v1.sql",
  "crm_commercial_chain_v1.sql", "crm_visit_outcomes_v1.sql", "crm_housing_simulations_v1.sql", "crm_campaign_financials_v1.sql",
  "crm_meta_lead_ingress_v1.sql", "crm_whatsapp_delivery_v1.sql", "crm_landing_capture_v1.sql", "crm_operational_business_release_v1.sql",
];
export const CATEGORIES = ["columns", "constraints", "function_grants", "functions", "policies", "schemas", "table_grants", "tables", "triggers", "views"];
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const canonical = input => JSON.stringify(input, (_, value) => value && !Array.isArray(value) && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
export async function buildReleasePlan(root = process.cwd()) {
  const historical = (await readdir(join(root, "supabase/migrations"))).filter(f => /^\d{14}_.+\.sql$/.test(f)).sort();
  const restricted = "20261126200403_crm_restricted_preview_capabilities.sql";
  const approvedBytes = await readFile(join(root, "supabase/historical", restricted));
  if (historical.length !== 25 || hash(approvedBytes) !== "eda35818c0c89c997bfb81e819ee5746e65088fd4bd9b0c5ad44b8461b5dc763") throw Error("Historical contract differs; stop.");
  const baseline = [...historical, restricted].map(name => ({ version: name.slice(0, 14), name: name.slice(15, -4) }));
  const units = [];
  for (const [i, file] of RELEASE_FILES.entries()) {
    const raw = await readFile(join(root, "supabase/proposed", file));
    const lf = raw.toString("utf8").replace(/\r\n/g, "\n");
    if (!/^begin;/m.test(lf) || !/commit;\s*$/.test(lf)) throw Error(`Transaction boundary missing: ${file}`);
    units.push({ order: i + 1, file: `supabase/proposed/${file}`, raw_sha256: hash(raw), lf_sha256: hash(lf), bytes: raw.length,
      status: "PROPOSED_NOT_APPLIED", migration_version: null, requires_previous_units: i > 0 ? [i] : [] });
  }
  return { format: "crm-operational-release-v1", project: PROJECT, remote_execution: false, baseline_crm_history: baseline,
    expected_crm_before: 26, expected_crm_after: 26 + units.length, units,
    version_gate: "Generate official migration versions and freeze their canonical hashes only after independent review. No active migration was added.",
    recovery_gate: "New reviewed 26-version baseline and matching backup/isolated restore required; old 22/25-version helper must fail, never be bypassed.",
    external_activation: "EXCLUDED: all providers, outbound messages, cron and paid campaigns remain disabled", shared_staging_impact: "Business blanket denial removed only after all prior proposals; original private portfolio RLS and Storage/media restrictions remain." };
}
export function verifyRecoverySnapshot(approved, current, expectedCrm) {
  for (const snapshot of [approved, current]) {
    if (snapshot?.project !== PROJECT || snapshot.contract_version !== 3 || snapshot.platform?.snapshot_version !== 2) throw Error("Recovery identity/version mismatch");
    if (snapshot.fingerprint?.algorithm_version !== "crm-recovery-catalog-v2" || canonical(Object.keys(snapshot.fingerprint.categories || {}).sort()) !== canonical(CATEGORIES)) throw Error("Exactly ten versioned fingerprints required");
    for (const key of CATEGORIES) if (!Number.isSafeInteger(snapshot.fingerprint.categories[key].count) || snapshot.fingerprint.categories[key].count < 1 || !/^[a-f0-9]{32}$/.test(snapshot.fingerprint.categories[key].md5)) throw Error("Invalid fingerprint");
    if (canonical(snapshot.platform.crm_history) !== canonical(expectedCrm)) throw Error("Full 26-version CRM history differs");
    const storage = snapshot.platform.storage_history, auth = snapshot.platform.auth_history;
    if (!Array.isArray(storage) || storage.length !== 82 || storage.some((s, i) => s.id !== i || typeof s.name !== "string" || !s.name || !/^[a-f0-9]{40}$/.test(s.hash))) throw Error("Full Storage 0..81 history required");
    if (storage[81].name !== "s3-multipart-uploads-parts-index" || storage[81].hash !== "ffc7c8ec576435de8231e5d2f5b3f76679fde502") throw Error("Storage81 differs");
    if (!Array.isArray(auth) || auth.length !== 85 || new Set(auth).size !== 85 || auth.some(v => v !== "00" && !/^\d{14}$/.test(v)) || !auth.includes("00") || !auth.includes("20261116120000")) throw Error("Full reviewed Auth85 history including historical 00 required");
    if (!Array.isArray(snapshot.platform.roles) || !snapshot.platform.roles.length || !Array.isArray(snapshot.platform.memberships)) throw Error("Roles/memberships required");
    if (snapshot.indexes?.algorithm_version !== "crm-recovery-indexes-v1" || !Array.isArray(snapshot.indexes.items) || snapshot.indexes.items.length !== 274 || snapshot.indexes.items.some(i => !i.valid || !i.ready || !i.live || !i.owner || !i.definition)) throw Error("All 274 reviewed indexes required");
    if (snapshot.fingerprint.categories.columns.count !== 811) throw Error("Unexpected column delta; review needed");
  }
  // Compare every name/hash, owner, membership, definition and ACL category; never count alone.
  for (const key of ["platform", "fingerprint", "indexes"]) if (canonical(approved[key]) !== canonical(current[key])) throw Error(`Unexpected ${key} delta; stop and investigate`);
  return { status: "PASS", scope: "catalog and histories only; not proof of identical business/Auth row data" };
}
export async function verifyRecoveryFiles(approvedFile, expectedHash, currentFile, expectedCrm) {
  if (!/^[a-f0-9]{64}$/i.test(expectedHash)) throw Error("Explicit reviewed baseline hash required");
  const bytes = await readFile(approvedFile);
  if (hash(bytes) !== expectedHash.toLowerCase()) throw Error("Reviewed baseline SHA-256 mismatch");
  return verifyRecoverySnapshot(JSON.parse(bytes), JSON.parse(await readFile(currentFile, "utf8")), expectedCrm);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const plan = await buildReleasePlan();
  if (process.argv.length === 2) console.log(JSON.stringify(plan, null, 2));
  else if (process.argv.length === 6 && process.argv[2] === "--verify-recovery") {
    console.log(JSON.stringify(await verifyRecoveryFiles(process.argv[3], process.argv[4], process.argv[5], plan.baseline_crm_history)));
  } else throw Error("Usage: node script OR --verify-recovery <approved-file> <raw-sha256> <current-file>. Never defaults to an old backup.");
}
