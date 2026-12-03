import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const A = '33333333-3333-4333-8333-333333333333';
const B = '44444444-4444-4444-8444-444444444444';
const M = '22222222-2222-4222-8222-222222222222';
const readSql = async file => (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');

test('full historical schema and all post-19 migrations: durable A/B RPC flow survives restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'crm-partnership-pg-'));
  let db = new PGlite(directory);
  const rpc = async (user, name, params = []) => {
    assert.match(name, /^crm_partnership_(list|options|change|share|history|review_queue)$/);
    await db.exec('begin;set local role authenticated');
    try {
      await db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)", [user, JSON.stringify({ sub: user, role: 'authenticated' })]);
      const result = await db.query(`select public.${name}(${params.map((_, i) => '$' + (i + 1)).join(',')}) as value`, params);
      await db.exec('commit'); return result.rows[0].value;
    } catch (error) { await db.exec('rollback'); throw error; }
  };
  const change = (user, id, action, revision, terms = null, percentage = null, reason = null) => rpc(user, 'crm_partnership_change', [id, action, revision, randomUUID(), action === 'invite' ? 1 : null, action === 'invite' ? B : null, terms, percentage, reason]);
  const deny = promise => assert.rejects(promise, error => { assert.equal(error.code, '42501'); return true; });
  try {
    await db.exec(await readSql('tests/fixtures/crm-schema-20261019.sql'));
    // Ads migration ACL prerequisite only; never used as an RPC execution role.
    await db.exec('create role service_role nologin');
    const migrations = (await readdir('supabase/migrations')).filter(name => name >= '20261019' && name.endsWith('.sql')).sort();
    assert.ok(migrations.includes('20261125140440_crm_quick_client_revision_conflict.sql'));
    for (const name of migrations) await db.exec(await readSql(join('supabase/migrations', name)));
    await db.exec("insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic partnership test')");
    for (const [id, role] of [[A, 'broker'], [B, 'broker'], [M, 'manager']]) {
      await db.query('insert into auth.users(id,email) values($1,$2)', [id, `${role}-${id}@example.invalid`]);
      await db.query('insert into user_roles(id,role) values($1,$2)', [id, role]);
      if (role === 'broker') await db.query('insert into brokers(id,name,active) values($1,$2,true)', [id, id === A ? 'Synthetic A' : 'Synthetic B']);
    }
    await db.query(`insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id,workflow_status,publish_on_site,presentation_enabled,shareable_by_other_brokers)
      overriding system value values(1,'Synthetic property','synthetic-partnership','PRIVATE NOTES','Synthetic city','casas','100000.01',$1,$1,'publicado',false,true,false)`, [A]);
    await db.query('insert into clients(id,name,phone,broker_id) values(1,$1,$2,$3)', ['Synthetic private client', '83999990000', A]);
    const original = (await db.query('select owner_id,broker_id,property_code from properties where id=1')).rows[0];
    assert.ok(original.property_code); assert.doesNotMatch(original.property_code, /DEMO/);
    const boundary = "select tablename,policyname,qual,with_check from pg_policies where tablename in ('properties','clients') order by tablename,policyname";
    const before = (await db.query(boundary)).rows;
    await db.exec(await readSql('supabase/proposed/crm_partnerships_v1.sql'));
    assert.deepEqual((await db.query(boundary)).rows, before);
    const id = randomUUID();
    assert.equal((await rpc(A, 'crm_partnership_options')).properties[0].id, 1);
    assert.equal((await change(A, id, 'invite', 0, 'Initial non-financial scope', null, 'Initial invitation')).status, 'pending');
    assert.equal((await change(A, id, 'approve', 1)).status, 'pending');
    await deny(rpc(B, 'crm_partnership_share', [id]));
    assert.equal((await change(B, id, 'accept', 2)).status, 'active');
    assert.equal((await rpc(B, 'crm_partnership_share', [id])).title, 'Synthetic property');
    await db.close(); db = new PGlite(directory);
    assert.equal((await rpc(B, 'crm_partnership_list'))[0].status, 'active');
    assert.equal((await rpc(B, 'crm_partnership_history', [id])).events.length, 3);
    assert.equal((await change(B, id, 'revise', 3, 'Future scope only', '12.34', 'Renegotiation')).version, 2);
    await deny(rpc(B, 'crm_partnership_share', [id]));
    await change(A, id, 'approve', 4); await change(B, id, 'accept', 5);
    assert.equal((await rpc(M, 'crm_partnership_review_queue'))[0].id, id);
    await deny(rpc(M, 'crm_partnership_history', [id]));
    assert.equal((await change(M, id, 'review', 6)).status, 'active');
    await assert.rejects(change(A, id, 'revoke', 6), error => { assert.equal(error.code, 'PT409'); return true; });
    await change(A, id, 'revoke', 7);
    await deny(rpc(B, 'crm_partnership_share', [id]));
    const h = await rpc(B, 'crm_partnership_history', [id]);
    assert.equal(h.versions.length, 2); assert.equal(h.events.length, 8);
    assert.deepEqual((await db.query('select owner_id,broker_id,property_code from properties where id=1')).rows[0], original);
    await db.close(); db = new PGlite(directory);
    assert.equal((await rpc(A, 'crm_partnership_list'))[0].status, 'revoked');
    await deny(rpc(A, 'crm_partnership_share', [id]));
    assert.equal((await rpc(A, 'crm_partnership_history', [id])).events.length, 8);
  } finally {
    await db.close();
    assert.ok(directory.startsWith(join(tmpdir(), 'crm-partnership-pg-')));
    await rm(directory, { recursive: true, force: true });
  }
});
