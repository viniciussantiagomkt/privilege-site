import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createLocalCommerce } from "../scripts/crm-local-commerce.mjs";
import { demoData, DEMO_PROFILES } from "./fixtures/operational-demo-data.mjs";

test("integrated candidate: existing proposal, explicit provenance, closing milestones and visit followup", async () => {
  const store = await createLocalCommerce({ memory: true, data: demoData(), profiles: DEMO_PROFILES });
  const [a, b] = DEMO_PROFILES;
  const rpc = (name, args, profile = a) => store.rpc(profile, name, args);
  const url = name => new URL(`http://127.0.0.1/rest/v1/${name}`);
  try {
    const proposal = await rpc("crm_save_proposal", { p_id: null, p_expected_revision: 0, p_request_id: randomUUID(), p_payload: { client_id: 1, property_id: 1, value: "580000.00" } });
    await rpc("crm_commercial_chain_command", { p_request_id: randomUUID(), p_payload: { action: "link", proposal_id: proposal.id, expected_revision: 0, proposal_revision: proposal.workflow_revision, lead_id: 1, reason: "Origem confirmada pela fixture local" } });
    assert.equal((await rpc("crm_commercial_chain_load", { p_proposal_id: proposal.id })).chain.lead_id, 1);
    await assert.rejects(rpc("crm_commercial_chain_load", { p_proposal_id: proposal.id }, b), { code: "42501" });
    const closing = await rpc("crm_closing_command", { p_request: randomUUID(), p_payload: { action: "create", proposal_id: proposal.id, kind: "financiamento", due_at: "2030-12-20T12:00:00Z" } });
    await rpc("crm_closing_milestones_command", { p_request: randomUUID(), p_payload: { action: "initialize", case_id: closing.case_id, revision: 0 } });
    const milestones = await rpc("crm_closing_milestones_read", { p_case: closing.case_id });
    assert.equal(milestones.milestones.length, 6);
    assert.equal(milestones.milestones[0].stage, "simulacao");
    await assert.rejects(rpc("crm_closing_milestones_read", { p_case: closing.case_id }, b), { code: "42501" });
    const original = (await store.rest(a, "visits", "GET", url("visits?id=eq.1")))[0];
    const beforeTasks = await store.rest(a, "tasks", "GET", url("tasks"));
    const outcome = await rpc("crm_visit_outcome_record", { p_id: original.id, p_expected_revision: original.outcome_revision, p_request_id: randomUUID(), p_payload: {
      client_id: original.client_id, property_id: original.property_id, outcome: "confirmed", result: "Confirmacao sintetica local", reason: "Acordo manual de teste", scheduled_at: original.scheduled_at, occurred_at: null,
      followup_due_at: "2031-01-05T12:00:00Z", followup_title: "HML retorno integrado",
    } });
    assert.ok(outcome.changed && outcome.task_id && outcome.event_id);
    const afterTasks = await store.rest(a, "tasks", "GET", url("tasks"));
    assert.equal(afterTasks.length, beforeTasks.length + 1);
    assert.equal(afterTasks.find(t => t.id === outcome.task_id).visit_outcome_event_id, outcome.event_id);
    const detail = await rpc("crm_visit_outcome_detail", { p_id: original.id, p_before_revision: null });
    assert.equal(detail.events[0].followup.id, outcome.task_id);
    await assert.rejects(rpc("crm_visit_outcome_detail", { p_id: original.id, p_before_revision: null }, b), { code: "42501" });
  } finally { await store.close(); }
});
