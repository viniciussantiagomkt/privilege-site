import test from "node:test";
import assert from "node:assert/strict";
import { createLocalCommerce } from "../scripts/crm-local-commerce.mjs";
import { demoData, DEMO_PROFILES } from "./fixtures/operational-demo-data.mjs";

test("persistent local presentation uses existing guards, scoped history and one explicit followup", async () => {
  const store = await createLocalCommerce({ memory: true, proposedFiles: [], data: demoData(), profiles: DEMO_PROFILES });
  const [a, b] = DEMO_PROFILES;
  const url = query => new URL(`http://127.0.0.1/rest/v1/${query}`);
  try {
    await store.rest(a, "crm_automation_preferences", "POST", url("crm_automation_preferences"), {
      owner_id: a.id, share_followup: true, followup_days: 3,
    }, { mergeDuplicates: true });
    const before = await store.rest(a, "tasks", "GET", url("tasks"));
    const [share] = await store.rest(a, "marketing_shares", "POST", url("marketing_shares"), {
      property_ids: [1], asset_ids: [], lead_id: 1, client_id: 1, title: "HML local presentation", channel: "copy",
    });
    assert.ok(share.id && share.token);
    const after = await store.rest(a, "tasks", "GET", url("tasks"));
    assert.equal(after.length, before.length + 1);
    assert.equal(after.at(-1).lead_id, 1);
    assert.equal((await store.rest(b, "marketing_shares", "GET", url(`marketing_shares?id=eq.${share.id}`))).length, 0);
    const activitiesBefore = await store.rest(a, "lead_activities", "GET", url("lead_activities?lead_id=eq.1"));
    await assert.rejects(store.rpc(b, "crm_confirm_presentation_share", { target_share: share.id }), { code: "42501" });
    assert.equal(await store.rpc(a, "crm_confirm_presentation_share", { target_share: share.id }), true);
    assert.equal(await store.rpc(a, "crm_confirm_presentation_share", { target_share: share.id }), true);
    const activities = await store.rest(a, "lead_activities", "GET", url("lead_activities?lead_id=eq.1"));
    assert.equal(activities.length, activitiesBefore.length + 1);
    assert.equal((await store.rest(a, "tasks", "GET", url("tasks"))).length, after.length);
    assert.equal((await store.rest(b, "lead_activities", "GET", url("lead_activities?lead_id=eq.1"))).length, 0);
    await store.rest(a, "marketing_shares", "PATCH", url(`marketing_shares?id=eq.${share.id}`), { revoked_at: new Date().toISOString() });
    assert.ok((await store.rest(a, "marketing_shares", "GET", url(`marketing_shares?id=eq.${share.id}`)))[0].revoked_at);
  } finally { await store.close(); }
});
