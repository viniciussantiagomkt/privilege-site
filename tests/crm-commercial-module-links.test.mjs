import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createLocalCommerce } from "../scripts/crm-local-commerce.mjs";
import { demoData, DEMO_PROFILES } from "./fixtures/operational-demo-data.mjs";

test("combined local commerce: own proposal CRUD, closing links and atomic context conflicts", async t => {
  // Deliberately use the adapter's complete default proposedFiles, not a copied SQL setup.
  const store = await createLocalCommerce({
    memory: true,
    data: demoData(new Date("2026-12-03T12:00:00Z")),
    profiles: DEMO_PROFILES,
  });
  const [a, b] = DEMO_PROFILES;
  const save = (profile, id, revision, payload, request = randomUUID()) => store.rpc(profile, "crm_save_proposal", {
    p_id: id, p_expected_revision: revision, p_request_id: request, p_payload: payload,
  });
  const load = profile => store.rpc(profile, "crm_proposal_workflow_load", {});
  const closing = (profile, payload) => store.rpc(profile, "crm_closing_command", {
    p_request: randomUUID(), p_payload: payload,
  });
  let proposal, linked;
  const detail = () => store.rpc(a, "crm_closing_detail", { p_case: linked.case_id });
  try {
    await t.test("create, read, update, archive and restore own proposal", async () => {
      proposal = await save(a, null, 0, {
        client_id: 1, property_id: 1, value: "550000.25", status: "rascunho",
      });
      assert.ok(proposal.id > 2);
      assert.equal(proposal.broker_id, a.id);
      assert.equal(proposal.workflow_revision, 1);
      assert.deepEqual((await load(a)).proposals.find(p => p.id === proposal.id), proposal);
      proposal = await save(a, proposal.id, 1, { value: "560000.50", workflow_terms: "Synthetic terms" });
      assert.equal(Number(proposal.value), 560000.5);
      assert.equal(proposal.workflow_terms, "Synthetic terms");
      assert.equal(proposal.workflow_revision, 2);
      // Deletion is the workflow's reversible archive operation, not a physical DELETE.
      proposal = await save(a, proposal.id, 2, { archived: true });
      assert.ok(proposal.workflow_archived_at);
      proposal = await save(a, proposal.id, 3, { archived: false });
      assert.equal(proposal.workflow_archived_at, null);
      assert.equal(proposal.workflow_revision, 4);
      assert.equal((await load(a)).events.filter(e => e.proposal_id === proposal.id).length, 4);
      assert.ok(!(await load(b)).proposals.some(p => p.id === proposal.id));
    });

    await t.test("closing case references the newly persisted proposal and its real context", async () => {
      linked = await closing(a, {
        action: "create", proposal_id: proposal.id, kind: "documentacao", due_at: "2026-12-20T12:00:00Z",
      });
      const snapshot = await detail();
      assert.equal(snapshot.case.proposal_id, proposal.id);
      assert.equal(snapshot.case.client_id, proposal.client_id);
      assert.equal(snapshot.case.property_id, proposal.property_id);
      assert.equal(snapshot.case.owner_id, a.id);
      assert.equal(snapshot.case.revision, 1);
      assert.equal(snapshot.history.length, 1);
      assert.ok((await store.rpc(a, "crm_closing_list", {})).some(c => c.id === linked.case_id));
    });

    await t.test("each valid own context change is PT409 and leaves revision/history unchanged", async () => {
      for (const payload of [{ client_id: 2 }, { property_id: 2 }]) {
        const before = await load(a);
        const closingBefore = await detail();
        const request = randomUUID();
        await assert.rejects(save(a, proposal.id, proposal.workflow_revision, payload, request), { code: "PT409" });
        assert.deepEqual(await load(a), before);
        assert.deepEqual(await detail(), closingBefore);
        // The failed transaction must not consume the idempotency receipt either.
        proposal = await save(a, proposal.id, proposal.workflow_revision, { workflow_terms: JSON.stringify(payload) }, request);
        assert.equal(proposal.workflow_revision, before.proposals.find(p => p.id === proposal.id).workflow_revision + 1);
        assert.equal(proposal.client_id, 1);
        assert.equal(proposal.property_id, 1);
      }
    });

    await t.test("valid B references and B access remain 42501, not business conflicts", async () => {
      const foreign = await save(b, null, 0, { client_id: 3, property_id: 4, value: "900000" });
      assert.equal(foreign.broker_id, b.id);
      const before = await load(a);
      const closingBefore = await detail();
      for (const payload of [{ client_id: 3 }, { property_id: 4 }, { broker_id: b.id }]) {
        await assert.rejects(save(a, proposal.id, proposal.workflow_revision, payload), { code: "42501" });
        await assert.rejects(save(a, null, 0, { client_id: 1, property_id: 1, value: "100", ...payload }), { code: "42501" });
      }
      await assert.rejects(save(b, proposal.id, proposal.workflow_revision, { value: "1" }), { code: "42501" });
      await assert.rejects(closing(a, {
        action: "create", proposal_id: foreign.id, kind: "financiamento", due_at: "2026-12-20T12:00:00Z",
      }), { code: "42501" });
      await assert.rejects(store.rpc(b, "crm_closing_detail", { p_case: linked.case_id }), { code: "42501" });
      assert.deepEqual(await load(a), before);
      assert.deepEqual(await detail(), closingBefore);
    });
  } finally {
    await store.close();
  }
});
