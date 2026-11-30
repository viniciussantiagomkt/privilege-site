import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

export async function runPreviewGate({ db, check, ids }) {
  const { runPreviewGuardScenarios } = await import("./crm-preview-guard-scenarios.mjs");
  await runPreviewGuardScenarios({ db, check });
  const sql = readFileSync("supabase/proposed/20261126200403_crm_restricted_preview_capabilities.sql", "utf8");
  const body = sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
  // A single enclosing transaction proves reversible DDL without publishing a rollback
  // that could restore stale ACLs remotely. Every failed statement has its own savepoint.
  async function as(who, query, params = []) {
    await db.exec("savepoint actor_call");
    try {
      await db.exec("set local role " + (who === "anon" ? "anon" : "authenticated"));
      await db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",
        [ids[who] || "", JSON.stringify({ sub: ids[who], role: who === "anon" ? "anon" : "authenticated" })]);
      const out = await db.query(query, params);
      await db.exec("reset role; release savepoint actor_call");
      return out.rows;
    } catch (e) {
      await db.exec("rollback to savepoint actor_call; release savepoint actor_call");
      throw e;
    }
  }
  const fingerprint = async () => (await db.query(`select
    (select jsonb_agg(x order by x::text) from (select schemaname,tablename,policyname,cmd,roles,qual,with_check from pg_policies where schemaname in ('public','storage')) x) policies,
    (select jsonb_agg(x order by x::text) from (select n.nspname,p.proname,p.proacl::text,p.prosrc,p.proowner from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','crm_private')) x) functions,
    (select jsonb_agg(x order by x::text) from (select tgrelid,tgname,pg_get_triggerdef(oid) definition from pg_trigger where not tgisinternal) x) triggers`)).rows;
  const before = await fingerprint();
  await db.exec("begin");
  try {
    // Test-only permissive paths prove the restrictive policies dominate another
    // policy and cover update/delete/upsert rather than relying on missing grants.
    await db.exec("create policy fixture_storage_write on storage.objects for all to authenticated using(split_part(name,'/',1)=auth.uid()::text) with check(split_part(name,'/',1)=auth.uid()::text); create unique index fixture_storage_name on storage.objects(bucket_id,name)");
    const path = `${ids.a}/${randomUUID()}.webp`;
    const proposal = (await db.query("select id from proposals order by id limit 1")).rows[0];
    assert.ok(proposal, "known proposal fixture required");
    await db.query("insert into negotiations(proposal_id,notes) values($1,'Synthetic gate fixture')", [proposal.id]);
    await check("preview: positive own Storage write exists before gate", async () => {
      assert.equal((await as("a", "insert into storage.objects(bucket_id,name) values('crm-property-images',$1) returning name", [path])).length, 1);
    });
    await check("preview: executor without Storage ownership is rejected before DDL", async () => {
      const guard = body.match(/do \$\$[\s\S]*?end \$\$;/)?.[0];
      assert.ok(guard);
      await assert.rejects(as("a", guard), e => e.code === "42501");
    });
    await check("preview: business RLS drift aborts instead of accepting an ineffective policy", async () => {
      await db.exec("savepoint rls_drift; alter table public.proposals disable row level security");
      try { await assert.rejects(db.query(body.match(/do \$\$[\s\S]*?end \$\$;/)[0]), e => e.code === "55000"); }
      finally { await db.exec("rollback to savepoint rls_drift; release savepoint rls_drift"); }
    });
    await db.exec(body);
    for (const who of ["a", "b", "manager", "admin"]) {
      for (const bucket of ["crm-property-images", "crm-marketing"]) {
        await check(`preview: ${who} ${bucket} INSERT strictly 42501`, async () => {
          await assert.rejects(as(who, "insert into storage.objects(bucket_id,name) values($1,$2) returning name", [bucket, `${ids[who]}/${randomUUID()}.webp`]), e => e.code === "42501");
        });
      }
      for (const table of ["proposals", "negotiations", "sales", "sale_confirmations"]) {
        await check(`preview: ${who} ${table} SELECT no known rows`, async () => {
          const total = Number((await db.query(`select count(*) total from public.${table}`)).rows[0].total);
          if (["proposals", "negotiations"].includes(table)) assert.ok(total > 0, "known business fixture required");
          assert.equal((await as(who, `select * from public.${table}`)).length, 0);
        });
        await check(`preview: ${who} ${table} writes denied by statement trigger`, async () => {
          // Statement trigger must reject even before row payload/constraints.
          // This is a capability-denial test, NOT proof of ownership validation.
          await assert.rejects(as(who, `delete from public.${table} where false returning *`), e => e.code === "42501");
          await assert.rejects(as(who, `update public.${table} set ${table === "sale_confirmations" ? "revision=revision" : "id=id"} where false returning *`), e => e.code === "42501");
        });
      }
      await check(`preview: ${who} business RPCs ACL denied`, async () => {
        for (const call of ["crm_sale_review_queue()", "crm_management_metrics(180)", "crm_review_sale(1,1,'confirmed','fixture')"])
          await assert.rejects(as(who, `select ${call}`), e => e.code === "42501");
      });
      await check(`preview: ${who} login role and own clients preserved`, async () => {
        assert.equal((await as(who, "select current_user_role() role"))[0].role, ["a", "b"].includes(who) ? "broker" : who);
        const rows = await as(who, "select broker_id from clients");
        assert.ok(rows.length > 0);
        assert.ok(rows.every(r => r.broker_id === ids[who]));
      });
      await check(`preview: ${who} own task creation and completion preserved`, async () => {
        const client = (await as(who, "select id from clients where broker_id=auth.uid() and deleted_at is null order by id limit 1"))[0];
        assert.ok(client, "known own client required");
        const task = (await as(who, "insert into tasks(title,broker_id,client_id,due_at) values('Synthetic preview task',auth.uid(),$1,now()+interval '1 day') returning id", [client.id]))[0];
        assert.equal((await as(who, "update tasks set status='concluida' where id=$1 returning id", [task.id])).length,1);
      });
    }
    await check("preview: own Storage SELECT preserved; B cannot read A fixture", async () => {
      assert.equal((await as("a", "select name from storage.objects where name=$1", [path])).length, 1);
      assert.equal((await as("b", "select name from storage.objects where name=$1", [path])).length, 0);
    });
    await check("preview: known Storage UPDATE DELETE return no mutation", async () => {
      assert.equal((await as("a", "update storage.objects set metadata='{}' where name=$1 returning name", [path])).length, 0);
      assert.equal((await as("a", "delete from storage.objects where name=$1 returning name", [path])).length, 0);
      assert.equal((await db.query("select name from storage.objects where name=$1", [path])).rows.length, 1);
    });
    await check("preview: Storage upsert denied on known existing object", async () => {
      await assert.rejects(as("a", "insert into storage.objects(bucket_id,name) values('crm-property-images',$1) on conflict(bucket_id,name) do update set metadata='{}' returning name", [path]), e => e.code === "42501");
    });
    await check("preview: move from another bucket cannot bypass WITH CHECK", async () => {
      await db.query("insert into storage.buckets(id,name) values('fixture-other','fixture-other')");
      const other = `${ids.a}/${randomUUID()}.webp`;
      assert.equal((await as("a", "insert into storage.objects(bucket_id,name) values('fixture-other',$1) returning name", [other])).length,1);
      await assert.rejects(as("a", "update storage.objects set bucket_id='crm-marketing' where name=$1 returning name", [other]), e => e.code === "42501");
    });
    await check("preview: valid business INSERTs rejected even through owner execution", async () => {
      const p = (await db.query("select * from proposals where id=$1", [proposal.id])).rows[0];
      const statements = [
        ["insert into proposals(client_id,property_id,broker_id,value) values($1,$2,$3,$4)", [p.client_id,p.property_id,p.broker_id,p.value]],
        ["insert into negotiations(proposal_id,notes) values($1,'Synthetic conditions')", [p.id]],
        ["insert into sales(client_id,property_id,broker_id,value,date) values($1,$2,$3,$4,current_date)", [p.client_id,p.property_id,p.broker_id,p.value]],
      ];
      for (const [statement, params] of statements) {
        await db.exec("savepoint denied_insert");
        try { await assert.rejects(db.query(statement,params), e => e.code === "42501"); }
        finally { await db.exec("rollback to savepoint denied_insert; release savepoint denied_insert"); }
      }
    });
    for (const table of ["property_images", "property_videos", "asset_versions", "asset_relations"]) {
      await check(`preview: ${table} link DML also blocked for owner-executed writes`, async () => {
        await db.exec("savepoint denied_link");
        try { await assert.rejects(db.query(`delete from public.${table} where false returning *`), e => e.code === "42501"); }
        finally { await db.exec("rollback to savepoint denied_link; release savepoint denied_link"); }
      });
    }
    await check("preview: property core edit succeeds, direct media mutation denied", async () => {
      const id = Number((await as("a", "select id from properties where owner_id=auth.uid() order by id limit 1"))[0].id);
      assert.equal((await as("a", "update properties set title=title where id=$1 returning id", [id])).length, 1);
      await assert.rejects(as("a", "update properties set images=array['https://fixture.invalid/media.webp'] where id=$1 returning id", [id]), e => e.code === "42501");
      await assert.rejects(as("a", "select crm_save_property_media($1,array[]::text[],array[]::text[])", [id]), e => e.code === "42501");
    });
  } finally { await db.exec("rollback"); }
  await check("preview: rollback preserves original policy/function/trigger snapshots exactly", async () => assert.deepEqual(await fingerprint(), before));
}
