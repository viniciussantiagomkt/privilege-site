import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const sql = readFileSync('supabase/proposed/crm_partnerships_v1.sql', 'utf8');
const catalog = readFileSync('tests/fixtures/crm-schema-20261019.sql', 'utf8');
const roles = readFileSync('supabase/migrations/20261019165011_crm_private_portfolios_and_transfers.sql', 'utf8');
const A = '10000000-0000-4000-8000-000000000001';
const B = '10000000-0000-4000-8000-000000000002';
const C = '10000000-0000-4000-8000-000000000003';
const M = '10000000-0000-4000-8000-000000000004';
const D = '10000000-0000-4000-8000-000000000005';

test('actual PostgreSQL partnership persistence, consent, RLS and revisions (synthetic local identities)', async t => {
  const db = new PGlite();
  // Auth claim adapter only; tables and authorization helpers below are read from repository SQL.
  // No HTTP Auth, secrets, external messages, migrations or remote services.
  try {
    await db.exec(`create role anon; create role authenticated;
      create schema auth; create schema crm_private;
      create table auth.users(id uuid primary key,banned_until timestamptz);
      create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth,crm_private to authenticated,anon;
      grant execute on function auth.uid() to authenticated,anon;`);
    for (const table of ['brokers', 'user_roles', 'properties']) {
      const ddl = catalog.split(/\r?\n/).find(line => line.startsWith(`create table public."${table}" (`));
      assert.ok(ddl, `actual catalog table ${table}`);
      await db.exec(ddl);
      await db.exec(`alter table public.${table} add primary key(id);`);
    }
    for (const name of ['public.current_user_role', 'crm_private.eligible_broker']) {
      const fn = roles.match(new RegExp(`create (?:or replace )?function ${name.replaceAll('.', '\\.')}\\([^]*?\\$\\$;`, 'i'))?.[0];
      assert.ok(fn, `actual helper ${name}`);
      await db.exec(fn);
    }
    const operations = catalog.match(/CREATE OR REPLACE FUNCTION public\.can_manage_operations\(\)[^]*?\$function\$\s*;/)?.[0];
    assert.ok(operations);
    await db.exec(operations);
    await db.exec(`revoke all on function crm_private.eligible_broker(uuid) from public,anon;
      grant execute on function crm_private.eligible_broker(uuid) to authenticated;
      insert into auth.users(id) values ('${A}'),('${B}'),('${C}'),('${M}'),('${D}');
      insert into public.brokers(id,name,active) values ('${A}','A',true),('${B}','B',true),('${C}','C',true),('${D}','D',false);
      insert into public.user_roles(id,role) values ('${A}','broker'),('${B}','corretor'),('${C}','broker'),('${M}','manager'),('${D}','broker');
      insert into public.properties(title,slug,description,location,category,price,owner_id,broker_id,type,address,whatsapp,images)
      values ('Synthetic home','synthetic','PRIVATE DESCRIPTION','Synthetic city','casas','100000.01','${A}','${A}','casa','PRIVATE ADDRESS','PRIVATE CONTACT',array['PRIVATE MEDIA']),
      ('Delegated','delegated','private','Synthetic city','casas','200','${A}','${B}','casa','private','private','{}'),
      ('Foreign','foreign','private','Synthetic city','casas','300','${C}','${C}','casa','private','private','{}');
      alter table public.properties enable row level security;
      grant select on public.properties to authenticated;
      create policy fixture_own_property on public.properties for select to authenticated using(owner_id=auth.uid() and broker_id=auth.uid());
      create table public.clients(id bigint primary key,broker_id uuid,phone text);
      insert into public.clients values(1,'${A}','PRIVATE CLIENT');
      alter table public.clients enable row level security;
      grant select on public.clients to authenticated;
      create policy fixture_private_client on public.clients for select to authenticated using(broker_id=auth.uid());`);
    const boundaryBefore = (await db.query(`select tablename,policyname,qual,with_check from pg_policies where tablename in ('properties','clients') order by tablename,policyname`)).rows;
    await db.exec(sql);
    assert.deepEqual((await db.query(`select tablename,policyname,qual,with_check from pg_policies where tablename in ('properties','clients') order by tablename,policyname`)).rows, boundaryBefore);
    const as = async (user, query, params = [], role = 'authenticated') => {
      await db.exec('begin');
      try {
        await db.exec(`set local role ${role}`);
        await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user || '']);
        const result = await db.query(query, params);
        await db.exec('commit');
        return result.rows;
      } catch (error) { await db.exec('rollback'); throw error; }
    };
    const rpc = async (user, name, params = [], role) => (await as(user, `select public.${name}(${params.map((_, i) => '$' + (i + 1)).join(',')}) as value`, params, role))[0].value;
    const change = (user, id, action, revision, extra = {}) => rpc(user, 'crm_partnership_change', [id, action, revision, extra.key || randomUUID(), extra.property ?? null, extra.partner ?? null, extra.terms ?? null, extra.percentage ?? null, extra.reason ?? null]);
    const denied = promise => assert.rejects(promise, error => { assert.equal(error.code, '42501'); return true; });
    const code = (promise, expected) => assert.rejects(promise, error => { assert.equal(error.code, expected); return true; });
    const id = randomUUID();
    const invite = { property: 1, partner: B, terms: 'Visits only; no payment obligation', reason: 'Initial scope', key: randomUUID() };
    let agreement;
    await t.test('A options show eligible B/C, no disabled D or delegated property; no contacts', async () => {
      const options = await rpc(A, 'crm_partnership_options');
      assert.deepEqual(options.properties.map(p => p.id), [1]);
      assert.deepEqual(options.brokers.map(b => b.id), [B, C]);
      assert.doesNotMatch(JSON.stringify(options), /PRIVATE|email|phone|whatsapp|address|images/);
    });
    await t.test('foreign, delegated, disabled, self and anonymous invites are strict 42501', async () => {
      for (const [user, property, partner] of [[B, 1, A], [A, 2, B], [A, 3, B], [A, 999, B], [A, 1, D], [D, 1, B], [A, 1, A], [null, 1, B]])
        await denied(change(user, randomUUID(), 'invite', 0, { ...invite, key: randomUUID(), property, partner }));
      await denied(rpc(null, 'crm_partnership_list', [], 'anon'));
      await denied(rpc(null, 'crm_partnership_options', [], 'anon'));
    });
    await t.test('invite persists canonical contract without implicit consent or percentage', async () => {
      agreement = await change(A, id, 'invite', 0, invite);
      assert.equal(agreement.status, 'pending'); assert.equal(agreement.revision, 1);
      assert.equal(agreement.owner_id, A); assert.equal(agreement.partner_id, B); assert.equal(agreement.property_id, 1);
      assert.equal((await rpc(B, 'crm_partnership_list'))[0].conditions.partner_percentage, null);
      await denied(rpc(B, 'crm_partnership_share', [id]));
    });
    await t.test('same actor request replay persists once; different payload cannot reuse key', async () => {
      assert.deepEqual(await change(A, id, 'invite', 0, invite), agreement);
      await code(change(A, id, 'invite', 0, { ...invite, terms: 'Changed' }), 'PT409');
      assert.equal((await rpc(A, 'crm_partnership_history', [id])).events.length, 1);
    });
    await t.test('participant-only RLS and history, no management blanket read', async () => {
      assert.equal((await as(B, 'select * from public.crm_partnerships')).length, 1);
      for (const user of [C, M, D, null]) {
        assert.deepEqual(await as(user, 'select * from public.crm_partnerships'), []);
        assert.deepEqual(await as(user, 'select * from public.crm_partnership_versions'), []);
        assert.deepEqual(await as(user, 'select * from public.crm_partnership_events'), []);
        await denied(rpc(user, 'crm_partnership_history', [id]));
        await denied(rpc(user, 'crm_partnership_share', [id]));
      }
      for (const user of [A, B]) assert.equal((await rpc(user, 'crm_partnership_history', [id])).events.length, 1);
      await denied(change(C, id, 'invite', 0, { ...invite, key: randomUUID() }));
      for (const user of [C, M, D]) await denied(change(user, id, 'accept', 1));
      await denied(change(A, id, 'accept', 1)); await denied(change(B, id, 'approve', 1));
      await denied(change(B, randomUUID(), 'accept', 1));
    });
    await t.test('direct writes and truncate denied with 42501, not validation failures', async () => {
      for (const user of [A, B, M]) for (const table of ['crm_partnerships', 'crm_partnership_versions', 'crm_partnership_events']) {
        await denied(as(user, `delete from public.${table}`));
        await denied(as(user, `update public.${table} set ${table === 'crm_partnerships' ? "status='active'" : "version=version"}`));
        await denied(as(user, `insert into public.${table} default values`));
        await denied(as(user, `truncate public.${table} cascade`));
      }
      await denied(as(null, 'select * from public.crm_partnerships', [], 'anon'));
    });
    await t.test('partner acceptance alone cannot share; explicit owner approval activates', async () => {
      agreement = await change(B, id, 'accept', 1);
      assert.equal(agreement.status, 'pending');
      await denied(rpc(B, 'crm_partnership_share', [id]));
      await code(change(A, id, 'approve', 1), 'PT409');
      agreement = await change(A, id, 'approve', 2);
      assert.equal(agreement.status, 'active');
      await code(change(A, id, 'approve', 3), 'PT409');
    });
    await t.test('curated snapshot only, no widened property/client SELECT', async () => {
      const snapshot = await rpc(B, 'crm_partnership_share', [id]);
      assert.deepEqual(Object.keys(snapshot).sort(), ['characteristics', 'location', 'price', 'title', 'type']);
      assert.deepEqual(Object.keys(snapshot.characteristics).sort(), ['area', 'bathrooms', 'bedrooms', 'garage']);
      assert.equal(snapshot.price, '100000.01');
      assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE|address|owner|client|media|token/);
      assert.deepEqual(await as(B, 'select * from public.properties where id=1'), []);
      assert.deepEqual(await as(M, 'select * from public.clients'), []);
      assert.deepEqual(await as(B, 'select * from public.clients'), []);
    });
    await t.test('eligibility, ownership, publication and disabled identities rechecked on every share', async () => {
      for (const [set, restore] of [
        ["status='vendido'", "status='ativo'"], ["workflow_status='rascunho'", "workflow_status='publicado'"],
        ["presentation_enabled=false", "presentation_enabled=true"], ["deleted_at=now()", "deleted_at=null"],
        [`owner_id='${C}'`, `owner_id='${A}'`], [`broker_id='${B}'`, `broker_id='${A}'`],
      ]) {
        await db.exec(`update public.properties set ${set} where id=1`);
        await denied(rpc(B, 'crm_partnership_share', [id]));
        await db.exec(`update public.properties set ${restore} where id=1`);
      }
      for (const user of [A, B]) {
        await db.query('update public.brokers set active=false where id=$1', [user]);
        await denied(rpc(B, 'crm_partnership_share', [id]));
        await db.query('update public.brokers set active=true where id=$1', [user]);
      }
      await db.query('update public.user_roles set disabled_at=now() where id=$1', [B]);
      await denied(rpc(B, 'crm_partnership_list')); await denied(change(B, id, 'revoke', 3));
      for (const table of ['crm_partnerships', 'crm_partnership_versions', 'crm_partnership_events'])
        assert.deepEqual(await as(B, `select * from public.${table}`), []);
      await db.query('update public.user_roles set disabled_at=null where id=$1', [B]);
      await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1", [B]);
      await denied(rpc(B, 'crm_partnership_share', [id]));
      await db.query('update auth.users set banned_until=null where id=$1', [B]);
      assert.equal((await rpc(B, 'crm_partnership_share', [id])).title, 'Synthetic home');
    });
    await t.test('financial new version suspends access, requires fresh bilateral and independent management approval', async () => {
      agreement = await change(B, id, 'revise', 3, { terms: 'Future negotiated division only', percentage: '27.35', reason: 'New scope' });
      assert.equal(agreement.version, 2); assert.equal(agreement.status, 'pending');
      await denied(rpc(A, 'crm_partnership_share', [id]));
      await code(change(A, id, 'revise', 3, { terms: 'Racing version', reason: 'Race' }), 'PT409');
      agreement = await change(A, id, 'approve', 4);
      agreement = await change(B, id, 'accept', 5);
      assert.equal(agreement.status, 'pending');
      await denied(change(A, id, 'review', 6)); await denied(change(B, id, 'review', 6)); await denied(change(C, id, 'review', 6));
      await db.query("update public.user_roles set role='manager' where id=$1", [A]);
      await denied(change(A, id, 'review', 6));
      await db.query("update public.user_roles set role='broker' where id=$1", [A]);
      await denied(rpc(B, 'crm_partnership_review_queue'));
      const queue = await rpc(M, 'crm_partnership_review_queue');
      assert.equal(queue.length, 1); assert.equal(Number(queue[0].partner_percentage), 27.35);
      assert.doesNotMatch(JSON.stringify(queue), /PRIVATE|property_id|owner_id|partner_id|address|phone/);
      await db.query('update public.user_roles set disabled_at=now() where id=$1', [M]);
      await denied(change(M, id, 'review', 6));
      await db.query('update public.user_roles set disabled_at=null where id=$1', [M]);
      agreement = await change(M, id, 'review', 6);
      assert.equal(agreement.status, 'active'); assert.equal(agreement.revision, 7);
      assert.equal((await rpc(B, 'crm_partnership_share', [id])).title, 'Synthetic home');
      assert.deepEqual(await rpc(M, 'crm_partnership_review_queue'), []);
    });
    await t.test('immutable history and exact old terms preserved even for privileged update', async () => {
      const h = await rpc(B, 'crm_partnership_history', [id]);
      assert.equal(h.versions.length, 2); assert.equal(h.versions[0].terms, invite.terms);
      assert.equal(h.versions[0].partner_percentage, null); assert.equal(Number(h.versions[1].partner_percentage), 27.35);
      assert.equal(h.events.length, 7);
      for (const table of ['crm_partnership_versions', 'crm_partnership_events']) {
        await denied(db.exec(`update public.${table} set version=version`));
        await denied(db.exec(`delete from public.${table}`));
      }
    });
    await t.test('revocation prevents future reads, retains participant history, replay cannot reactivate', async () => {
      const key = randomUUID();
      agreement = await change(B, id, 'revoke', 7, { key });
      assert.equal(agreement.status, 'revoked');
      assert.deepEqual(await change(B, id, 'revoke', 7, { key }), agreement);
      for (const user of [A, B]) {
        await denied(rpc(user, 'crm_partnership_share', [id]));
        assert.equal((await rpc(user, 'crm_partnership_history', [id])).events.length, 8);
      }
      await code(change(A, id, 'revise', 8, { terms: 'Try reopen', reason: 'No' }), 'PT409');
      await change(A, id, 'invite', 0, invite); // old request result only, never restores access
      await denied(rpc(B, 'crm_partnership_share', [id]));
      assert.equal((await rpc(A, 'crm_partnership_list'))[0].status, 'revoked');
    });
    await t.test('invalid percentage/terms rollback whole transaction, no orphan agreement', async () => {
      for (const percentage of ['100.01', '-1', '10.001']) {
        const target = randomUUID();
        await code(change(A, target, 'invite', 0, { ...invite, key: randomUUID(), percentage }), '22023');
        assert.equal((await db.query('select * from public.crm_partnerships where id=$1', [target])).rows.length, 0);
      }
      await code(change(A, randomUUID(), 'invite', 0, { ...invite, key: randomUUID(), terms: ' ' }), '22023');
    });
    await t.test('explicit zero percent is not omitted and still requires independent review', async () => {
      const target = randomUUID();
      await change(A, target, 'invite', 0, { ...invite, key: randomUUID(), percentage: '0' });
      await change(A, target, 'approve', 1);
      assert.equal((await change(B, target, 'accept', 2)).status, 'pending');
      await denied(rpc(B, 'crm_partnership_share', [target]));
      assert.equal((await change(M, target, 'review', 3)).status, 'active');
      const history = await rpc(A, 'crm_partnership_history', [target]);
      assert.equal(Number(history.versions[0].partner_percentage), 0);
      await code(change(B, target, 'revoke', 4, { terms: 'Hidden replacement' }), '22023');
    });
  } finally { await db.close(); }
});
