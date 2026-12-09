import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

// Real PostgreSQL/WASM, historical schema + actual portfolio migrations.
// Synthetic claims/roles only; these tests make no HTTP/Auth/concurrency claim.
const sql = path => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
test("proposal workflow: PostgreSQL persistence, roles, revisions and transactional automation", async t => {
  const db = new PGlite();
  const ids = Object.fromEntries(["a", "b", "admin", "manager", "visitor", "disabled", "inactive", "banned"].map(k => [k, randomUUID()]));
  async function actor(who, query, args = []) {
    await db.exec(`begin; set local role ${who === "anon" ? "anon" : "authenticated"}`);
    try {
      await db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)", [ids[who] || "", JSON.stringify({ sub: ids[who], role: who === "anon" ? "anon" : "authenticated" })]);
      const result = await db.query(query, args);
      await db.exec("commit");
      return result.rows;
    } catch (e) { await db.exec("rollback"); throw e; }
  }
  const rpc = async (who, name, args = []) => {
    assert.ok(["crm_save_proposal", "crm_save_negotiation", "crm_proposal_workflow_status", "crm_proposal_followup_preference", "crm_proposal_workflow_load"].includes(name));
    return (await actor(who, `select public.${name}(${args.map((_, i) => `$${i + 1}`).join(",")}) as result`, args))[0].result;
  };
  const saveP = (who, id, rev, body, key = randomUUID()) => rpc(who, "crm_save_proposal", [id, rev, key, JSON.stringify(body)]);
  const saveN = (who, id, rev, body, key = randomUUID()) => rpc(who, "crm_save_negotiation", [id, rev, key, JSON.stringify(body)]);
  const rejects = (fn, code) => assert.rejects(fn, e => { assert.equal(e.code, code); return true; });
  try {
    await db.exec(sql("tests/fixtures/crm-schema-20261019.sql"));
    for (const file of readdirSync("supabase/migrations").filter(f => f.startsWith("20261019") || f === "20261028143926_crm_marketing_delivery_notifications.sql" || f.endsWith("_crm_optional_lead_reasons.sql")).sort()) await db.exec(sql(`supabase/migrations/${file}`));
    await db.exec("insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic local organization')");
    for (const [who, id] of Object.entries(ids)) {
      await db.query("insert into auth.users(id,email,banned_until) values($1,$2,$3)", [id, `${who}@example.invalid`, who === "banned" ? "2099-01-01" : null]);
      await db.query("insert into user_roles(id,role,disabled_at) values($1,$2,$3)", [id, ["admin", "manager", "visitor"].includes(who) ? who : "broker", who === "disabled" ? "2020-01-01" : null]);
      if (!["admin", "manager", "visitor"].includes(who)) await db.query("insert into brokers(id,name,active) values($1,$2,$3)", [id, who, who !== "inactive"]);
    }
    for (const [who, id] of [["a", 10], ["b", 20], ["admin", 30], ["manager", 40]]) {
      await db.query("insert into clients(id,name,broker_id) values($1,$2,$3)", [id, `Synthetic ${who}`, ids[who]]);
      await db.query("insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id,workflow_status,publish_on_site) overriding system value values($1,$2,$3,'Fixture','Fixture','casas','100000',$4,$4,'rascunho',false)", [id, `Synthetic ${who}`, `fixture-${id}`, ids[who]]);
    }
    // Existing rows remain in place and start at revision zero (no fabricated history).
    await db.query("insert into proposals(id,broker_id,client_id,property_id,value) values(90,$1,10,10,100)", [ids.a]);
    await db.exec("insert into proposals(id,value) values(91,100)");
    await db.exec(sql("supabase/proposed/crm_proposal_workflow_v1.sql"));
    let p, n;
    const payload = { client_id: 10, property_id: 10, value: "125000.25", workflow_terms: "Entrada e saldo", status: "rascunho" };
    await t.test("create persisted proposal and own references; old unowned row preserved but hidden", async () => {
      p = await saveP("a", null, 0, payload);
      assert.equal(p.workflow_revision, 1);
      const view = await rpc("a", "crm_proposal_workflow_load");
      assert.ok(view.proposals.some(x => x.id === p.id));
      assert.ok(view.proposals.some(x => x.id === 90 && x.workflow_revision === 0));
      assert.ok(!view.proposals.some(x => x.id === 91));
      assert.deepEqual(view.clients.map(x => x.id), [10]);
      assert.deepEqual(view.properties.map(x => x.id), [10]);
      assert.equal(view.preference.enabled, false);
      assert.equal(view.events.length, 1);
      assert.equal((await db.query("select count(*)::int as n from proposals where id=91")).rows[0].n, 1);
    });
    await t.test("strict 42501 foreign valid IDs, owner spoof, null owner, privileged roles outside own portfolio", async () => {
      for (const body of [{ ...payload, client_id: 20 }, { ...payload, property_id: 20 }, { ...payload, broker_id: ids.b }, { ...payload, broker_id: null }]) await rejects(() => saveP("a", null, 0, body), "42501");
      await rejects(() => saveP("a", 91, 0, { status: "enviada" }), "42501");
      for (const who of ["b", "admin", "manager"]) {
        await rejects(() => saveP(who, p.id, 1, { status: "enviada" }), "42501");
        assert.equal((await rpc(who, "crm_proposal_workflow_load")).proposals.length, 0);
      }
      for (const [who, ref] of [["admin", 30], ["manager", 40]]) assert.equal((await saveP(who, null, 0, { ...payload, client_id: ref, property_id: ref })).broker_id, ids[who]);
    });
    await t.test("disabled, visitor, inactive, banned, anonymous roles denied", async () => {
      for (const who of ["disabled", "visitor", "inactive", "banned", "anon"]) {
        await rejects(() => rpc(who, "crm_proposal_workflow_load"), "42501");
        await rejects(() => saveP(who, null, 0, payload), "42501");
      }
    });
    await t.test("budget precision, nonpositive, unknown fields, terms and revision spoof rejected", async () => {
      for (const value of ["0", "-1", "1.001", "NaN", "Infinity", "1000000000000", "1e4"]) await rejects(() => saveP("a", null, 0, { ...payload, value }), "22023");
      await rejects(() => saveP("a", p.id, 1, { workflow_revision: 77 }), "22023");
      await rejects(() => saveP("a", p.id, 1, { workflow_terms: "x".repeat(10001) }), "22023");
    });
    await t.test("opt-in preference, exact replay, content conflict PT409; atomic sent event creates task+notification once", async () => {
      const prefKey = randomUUID();
      assert.deepEqual(await rpc("a", "crm_proposal_followup_preference", [true, 3, prefKey]), { enabled: true, days: 3 });
      assert.deepEqual(await rpc("a", "crm_proposal_followup_preference", [true, 3, prefKey]), { enabled: true, days: 3 });
      await rejects(() => rpc("a", "crm_proposal_followup_preference", [false, 3, prefKey]), "PT409");
      await rejects(() => rpc("a", "crm_proposal_followup_preference", [true, 31, randomUUID()]), "22023");
      const key = randomUUID();
      const args = ["proposal", p.id, 1, key, "enviada"];
      p = await rpc("a", "crm_proposal_workflow_status", args);
      assert.deepEqual(await rpc("a", "crm_proposal_workflow_status", args), p);
      await rejects(() => rpc("a", "crm_proposal_workflow_status", ["proposal", p.id, 1, key, "aceita"]), "PT409");
      assert.equal(p.workflow_revision, 2);
      const view = await rpc("a", "crm_proposal_workflow_load");
      assert.equal(view.tasks.length, 1); assert.equal(view.tasks[0].proposal_id, p.id);
      const counts = (await db.query("select (select count(*)::int from tasks where proposal_id=$1) tasks,(select count(*)::int from notifications where proposal_workflow_event_id is not null) notifications", [p.id])).rows[0];
      assert.deepEqual(counts, { tasks: 1, notifications: 1 });
      assert.equal(view.events.filter(e => e.proposal_id === p.id).length, 2);
    });
    await t.test("stale proposal is PT409 and replay hash compares full original revision/payload", async () => {
      await rejects(() => saveP("a", p.id, 1, { value: "9" }), "PT409");
      await rejects(() => saveP("a", p.id, null, { status: "aceita" }), "PT409");
      const key = randomUUID();
      const created = await saveP("a", null, 0, payload, key);
      assert.deepEqual(await saveP("a", null, 0, payload, key), created);
      await rejects(() => saveP("a", null, 0, { ...payload, value: "100" }, key), "PT409");
    });
    await t.test("negotiation CRUD, own proposal validation, active uniqueness, history and stale PT409", async () => {
      const foreign = await saveP("b", null, 0, { ...payload, client_id: 20, property_id: 20 });
      await rejects(() => saveN("a", null, 0, { proposal_id: foreign.id }), "42501");
      const key = randomUUID();
      n = await saveN("a", null, 0, { proposal_id: p.id, notes: "Saldo em parcelas" }, key);
      assert.deepEqual(await saveN("a", null, 0, { proposal_id: p.id, notes: "Saldo em parcelas" }, key), n);
      await rejects(() => saveN("a", null, 0, { proposal_id: p.id }), "PT409");
      await rejects(() => saveN("b", n.id, 1, { notes: "forged" }), "42501");
      await rejects(() => saveN("a", n.id, 1, { proposal_id: foreign.id }), "42501");
      n = await rpc("a", "crm_proposal_workflow_status", ["negotiation", n.id, 1, randomUUID(), "em_andamento"]);
      await rejects(() => saveN("a", n.id, 1, { notes: "stale" }), "PT409");
      n = await saveN("a", n.id, 2, { notes: "Condicoes finais", status: "ganha" });
      assert.equal(n.workflow_revision, 3);
      const history = (await rpc("a", "crm_proposal_workflow_load")).events.filter(e => e.negotiation_id === n.id);
      assert.equal(history.length, 3); assert.equal(history[0].before_data.status, "em_andamento");
      n = await saveN("a", n.id, 3, { archived: true }); assert.ok(n.workflow_archived_at);
      n = await saveN("a", n.id, 4, { archived: false }); assert.equal(n.workflow_archived_at, null);
    });
    await t.test("proposal archive/restore preserves row and old revision-zero row is editable", async () => {
      p = await saveP("a", p.id, p.workflow_revision, { archived: true }); assert.ok(p.workflow_archived_at);
      p = await saveP("a", p.id, p.workflow_revision, { archived: false }); assert.equal(p.workflow_archived_at, null);
      assert.equal((await saveP("a", 90, 0, { value: "200" })).workflow_revision, 1);
    });
    await t.test("new sent revision creates one additional followup; field edits/no opt-in do not", async () => {
      const count = async () => (await db.query("select count(*)::int n from tasks where proposal_id=$1", [p.id])).rows[0].n;
      p = await saveP("a", p.id, p.workflow_revision, { workflow_terms: "Alteracao sem envio" }); assert.equal(await count(), 1);
      p = await saveP("a", p.id, p.workflow_revision, { status: "rascunho" });
      p = await saveP("a", p.id, p.workflow_revision, { status: "enviada" }); assert.equal(await count(), 2);
      await rpc("a", "crm_proposal_followup_preference", [false, 2, randomUUID()]);
      p = await saveP("a", p.id, p.workflow_revision, { status: "rascunho" });
      p = await saveP("a", p.id, p.workflow_revision, { status: "enviada" }); assert.equal(await count(), 2);
    });
    await t.test("failure inside automation rolls back proposal, history, task and receipt", async () => {
      await rpc("a", "crm_proposal_followup_preference", [true, 2, randomUUID()]);
      p = await saveP("a", p.id, p.workflow_revision, { status: "rascunho" });
      await db.exec("create function public.fixture_fail_notification() returns trigger language plpgsql as $$begin raise exception 'fixture failure'; end$$; create trigger fixture_fail before insert on notifications for each row execute function fixture_fail_notification()");
      const before = await rpc("a", "crm_proposal_workflow_load");
      const key = randomUUID();
      await rejects(() => saveP("a", p.id, p.workflow_revision, { status: "enviada" }, key), "P0001");
      const after = await rpc("a", "crm_proposal_workflow_load");
      assert.deepEqual(after, before);
      assert.equal((await db.query("select count(*)::int n from crm_proposal_workflow_receipts where request_id=$1", [key])).rows[0].n, 0);
      await db.exec("drop trigger fixture_fail on notifications; drop function fixture_fail_notification()");
    });
    await t.test("direct writes/history writes/private helper execution rejected; owner-only history RLS", async () => {
      for (const q of ["update proposals set workflow_revision=999 where id=$1", "update proposals set status='aceita' where id=$1", "delete from proposals where id=$1", "update negotiations set notes='forged' where id=$1", "delete from crm_proposal_workflow_events where proposal_id=$1", "update crm_proposal_workflow_receipts set result='{}' where true"]) await rejects(() => actor("a", q, q.includes("$1") ? [p.id] : []), "42501");
      await rejects(() => actor("a", "insert into proposals(broker_id,value) values($1,1)", [ids.a]), "42501");
      await rejects(() => actor("a", "insert into negotiations(proposal_id) values($1)", [p.id]), "42501");
      await rejects(() => actor("a", "select crm_private.proposal_workflow_actor()"), "42501");
      assert.equal((await actor("b", "select * from crm_proposal_workflow_events where proposal_id=$1", [p.id])).length, 0);
      assert.ok((await actor("a", "select * from crm_proposal_workflow_events where proposal_id=$1", [p.id])).length > 0);
      await db.exec("begin");
      await rejects(() => db.query("update crm_proposal_workflow_events set revision=100"), "42501");
      await db.exec("rollback");
    });
    await t.test("SQL business conflicts never raise native 40001", () => {
      const proposed = sql("supabase/proposed/crm_proposal_workflow_v1.sql");
      assert.doesNotMatch(proposed, /errcode\s*=\s*'40001'/i);
      assert.ok((proposed.match(/errcode='PT409'/g) || []).length >= 5);
    });
    await t.test("relational task links cannot be forged or detached; normal completion remains allowed", async () => {
      const task = (await db.query("select * from tasks where proposal_id=$1 order by id limit 1", [p.id])).rows[0];
      await rejects(() => actor("a", "update tasks set proposal_id=null,proposal_workflow_event_id=null where id=$1", [task.id]), "42501");
      await rejects(() => actor("a", "insert into tasks(title,broker_id,client_id,property_id,proposal_id,proposal_workflow_event_id,due_at) values('Forged',$1,10,10,$2,$3,now())", [ids.a, p.id, task.proposal_workflow_event_id]), "42501");
      const foreign = (await rpc("b", "crm_proposal_workflow_load")).proposals[0];
      await rejects(() => actor("a", "insert into tasks(title,broker_id,client_id,property_id,proposal_id,due_at) values('Forged',$1,10,10,$2,now())", [ids.a, foreign.id]), "42501");
      assert.equal((await actor("a", "update tasks set status='concluida' where id=$1 returning id", [task.id])).length, 1);
    });
    await t.test("receipt replay reauthorizes live and snapshot references for proposal and negotiation create/update/status", async () => {
      const replays=[];
      const remember=async(call)=>{
        const key=randomUUID(), result=await call('a',key);
        replays.push({result,call:who=>call(who,key)});
        return result;
      };
      let proposal=await remember((who,key)=>saveP(who,null,0,payload,key));
      const pid=proposal.id;
      proposal=await remember((who,key)=>saveP(who,pid,1,{workflow_terms:'Updated private terms'},key));
      proposal=await remember((who,key)=>rpc(who,'crm_proposal_workflow_status',['proposal',pid,2,key,'enviada']));
      let negotiation=await remember((who,key)=>saveN(who,null,0,{proposal_id:pid,notes:'Private negotiation'},key));
      const nid=negotiation.id;
      negotiation=await remember((who,key)=>saveN(who,nid,1,{notes:'Updated negotiation'},key));
      await remember((who,key)=>rpc(who,'crm_proposal_workflow_status',['negotiation',nid,2,key,'em_andamento']));
      const evidence=async()=>{
        const result={};
        for(const table of ['proposals','negotiations','crm_proposal_workflow_events','crm_proposal_workflow_receipts','tasks','notifications'])
          result[table]=(await db.query(`select to_jsonb(x) row from ${table} x order by to_jsonb(x)::text`)).rows;
        return result;
      };
      const before=await evidence();
      for(const replay of replays) {
        assert.deepEqual(await replay.call('a'),replay.result);
        for(const who of ['b','manager','admin']) await rejects(()=>replay.call(who),'42501');
      }
      const lifecycle=[
        ["update clients set broker_id=$1 where id=10",[ids.b],"update clients set broker_id=$1 where id=10",[ids.a]],
        ["update clients set deleted_at=now() where id=10",[],"update clients set deleted_at=null where id=10",[]],
        ["update properties set owner_id=$1,broker_id=$1 where id=10",[ids.b],"update properties set owner_id=$1,broker_id=$1 where id=10",[ids.a]],
        ["update properties set deleted_at=now() where id=10",[],"update properties set deleted_at=null where id=10",[]],
      ];
      for(const [change,args,restore,restoreArgs] of lifecycle) {
        await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids.admin]);
        await db.query(change,args);
        await db.query("select set_config('request.jwt.claim.sub','',false)");
        for(const replay of replays) await rejects(()=>replay.call('a'),'42501');
        assert.deepEqual(await evidence(),before);
        await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids.admin]);
        await db.query(restore,restoreArgs);
        await db.query("select set_config('request.jwt.claim.sub','',false)");
        for(const replay of replays) assert.deepEqual(await replay.call('a'),replay.result);
        assert.deepEqual(await evidence(),before);
      }
      // Repointing a proposal does not authorize disclosure of its old receipt snapshot.
      await db.query("insert into clients(id,name,broker_id) values(50,'Synthetic replacement',$1)",[ids.a]);
      await saveP('a',pid,proposal.workflow_revision,{client_id:50});
      await db.query('update clients set broker_id=$1 where id=10',[ids.b]);
      const changed=await evidence();
      for(const replay of replays.slice(0,3)) await rejects(()=>replay.call('a'),'42501');
      for(const replay of replays.slice(3)) assert.deepEqual(await replay.call('a'),replay.result);
      assert.deepEqual(await evidence(),changed);
      await db.query('update clients set broker_id=$1 where id=10',[ids.a]);
    });
    await t.test("bounded own coverage is explicit; authorized deep links prioritize older records", async () => {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids.a]);
      await db.exec("select setval(pg_get_serial_sequence('public.proposals','id'),1000)");
      await db.query("insert into clients(id,name,broker_id) select x,'Synthetic bounded client '||x,$1 from generate_series(1001,1205) x", [ids.a]);
      await db.query("insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id,workflow_status,publish_on_site) overriding system value select x,'Synthetic bounded property '||x,'bounded-'||x,'Fixture','Fixture','casas','1',$1,$1,'rascunho',false from generate_series(1001,1205) x", [ids.a]);
      await db.query("insert into proposals(broker_id,client_id,property_id,value) select $1,x,x,100 from generate_series(1001,1205) x", [ids.a]);
      await db.query("select set_config('request.jwt.claim.sub','',false)");
      const view = await rpc("a", "crm_proposal_workflow_load");
      for (const key of ["proposals", "clients", "properties", "events"]) {
        assert.equal(view[key].length, 200);
        assert.equal(view.coverage[key].loaded, 200);
        assert.ok(view.coverage[key].total > 200);
        assert.equal(view.coverage[key].truncated, true);
      }
      assert.ok(!view.proposals.some(x => x.id === p.id));
      const targeted = await rpc("a", "crm_proposal_workflow_load", [p.id, null]);
      assert.ok(targeted.proposals.some(x => x.id === p.id));
      assert.ok(targeted.clients.some(x => x.id === p.client_id));
      assert.ok(targeted.properties.some(x => x.id === p.property_id));
      assert.ok((await rpc("a", "crm_proposal_workflow_load", [null, n.id])).negotiations.some(x => x.id === n.id));
      await rejects(() => rpc("b", "crm_proposal_workflow_load", [p.id, null]), "42501");
      await rejects(() => rpc("b", "crm_proposal_workflow_load", [null, n.id]), "42501");
    });
  } finally { await db.close(); }
});
