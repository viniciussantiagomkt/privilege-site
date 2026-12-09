// PostgreSQL/WASM and synthetic identities only. No remote Auth/HTTP/database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
import { DEMO_PROFILES } from './fixtures/operational-demo-data.mjs';

const require = createRequire(import.meta.url);
const sql = file => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
function compile(file, dependencies = {}, suffix = '') {
  const exports = {};
  const js = ts.transpileModule(sql(file), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  new Function('require', 'exports', js + suffix)(name => dependencies[name] ?? require(name), exports);
  return exports;
}
const money = compile('lib/crm/commission-estimate.ts');
const api = compile('lib/crm/housing-simulator.ts', { './commission-estimate': money });
const base = { property_value: '200000.01', family_income: '10000.00', downpayment: '40000', fgts: '10000',
  subsidy: '0', rate: '10', rate_period: 'annual_effective', months: 360, system: 'PRICE' };
const input = x => ({ ...x, assumptions: 'housing-v1' });
const invalid = [
  { subsidy: null }, { subsidy: undefined }, { family_income: '0' }, { property_value: '0' },
  { rate: 'NaN' }, { rate: 'Infinity' }, { rate: '-1' }, { rate: '' }, { rate: '1.005' },
  { rate: '5.01', rate_period: 'monthly' }, { rate: '100.01' }, { rate_period: 'annual_nominal' },
  { months: 0 }, { months: 601 }, { months: 1.5 }, { months: null },
  { property_value: '10000000000.01' }, { property_value: 200000 }, { downpayment: '9999999999' },
  { fgts: '-0.01' }, { subsidy: '0.001' }, { system: 'OTHER' },
  { months: NaN }, { months: Infinity }, { rate: NaN }, { rate: Infinity },
  { family_income: 'NaN' }, { family_income: 'Infinity' }, { subsidy: 0 }, { fgts: null },
];
function invariant(result, months) {
  assert.equal(result.schedule.length, months);
  assert.equal(result.schedule.at(-1).balance, 0);
  assert.equal(result.schedule.reduce((n, s) => n + s.amortization, 0), result.principal);
  assert.equal(result.schedule.reduce((n, s) => n + s.payment, 0), result.total_paid);
  assert.equal(result.total_paid, result.principal + result.total_interest);
  let balance = result.principal;
  for (const [i, s] of result.schedule.entries()) {
    assert.ok(Object.values(s).every(n => Number.isSafeInteger(n) && n >= 0));
    assert.equal(s.month, i + 1); assert.equal(s.payment, s.interest + s.amortization);
    assert.equal(s.balance, balance - s.amortization); balance = s.balance;
  }
  assert.ok(Number.isFinite(result.commitment_percent));
}

test('housing JS: exact decimal/half-cent boundaries, SAC/Price golden cases, zero and compound annual rates', () => {
  assert.equal(money.estimateUnits('0,29'), 29);
  for (const change of invalid) assert.throws(() => api.housingCalculate({ ...base, ...change }), JSON.stringify(change));
  for (const system of ['SAC', 'PRICE']) {
    const tiny = api.housingCalculate({ ...base, system, property_value: '0.05', downpayment: '0', fgts: '0', rate: '0', months: 3 });
    assert.deepEqual(tiny.schedule.map(s => s.amortization), [2, 1, 2]); assert.equal(tiny.total_paid, 5);
    const paid = api.housingCalculate({ ...base, system, property_value: '50000', downpayment: '40000', rate: '0' });
    assert.equal(paid.principal, 0); invariant(paid, base.months);
    const half = api.housingCalculate({ ...base, system, property_value: '1.00', downpayment: '0', fgts: '0', rate: '0.50', rate_period: 'monthly', months: 1 });
    assert.equal(half.schedule[0].interest, 1); assert.equal(half.schedule[0].payment, 101);
    for (const rate of ['0', '0.01', '10', '100']) for (const months of [1, 2, 3, 360, 600]) {
      invariant(api.housingCalculate({ ...base, system, rate, months }), months);
    }
    invariant(api.housingCalculate({ ...base, system, property_value: '10000000000', downpayment: '0', fgts: '0', rate: '5', rate_period: 'monthly', months: 600 }), 600);
  }
  const reference = { ...base, property_value: '1000', downpayment: '0', fgts: '0', rate: '1', rate_period: 'monthly' };
  assert.deepEqual(api.housingCalculate({ ...reference, system: 'SAC', months: 3 }).schedule, [
    { month: 1, payment: 34333, interest: 1000, amortization: 33333, balance: 66667 },
    { month: 2, payment: 34001, interest: 667, amortization: 33334, balance: 33333 },
    { month: 3, payment: 33666, interest: 333, amortization: 33333, balance: 0 },
  ]);
  assert.equal(api.housingCalculate({ ...reference, months: 12 }).schedule[0].payment, 8885);
  const annual = api.housingCalculate({ ...reference, rate: '12', rate_period: 'annual_effective', months: 1 });
  assert.equal(annual.monthly_rate, '0.009488792935'); assert.equal(annual.schedule[0].interest, 949);
  assert.notEqual(annual.monthly_rate, '0.010000000000');
  assert.equal(api.housingCalculate(base).principal, 15000001);
});

test('housing RPC: exact arguments, versioned assumptions, unavailable persistence, CAS vs serialization', async () => {
  const calls = []; const client = { rpc: async (name, args) => { calls.push([name, args]); return { data: true, error: null }; } };
  await api.housingRead(client, 1); await api.housingRead(client, 1, 10);
  await api.housingSave(client, 1, 2, 3, base, 'request'); await api.housingShare(client, 1, 4, true, 24);
  await api.housingRevoke(client, 1, 4); await api.housingPublicRead(client, 'secret');
  assert.deepEqual(calls, [
    ['crm_housing_read', { p_client: 1, p_before: null }], ['crm_housing_read', { p_client: 1, p_before: 10 }],
    ['crm_housing_save', { p_client: 1, p_property: 2, p_revision: 3, p_input: input(base), p_request: 'request' }],
    ['crm_housing_share', { p_client: 1, p_revision: 4, p_opt_in: true, p_hours: 24 }],
    ['crm_housing_revoke', { p_client: 1, p_revision: 4 }], ['crm_housing_public', { p_token: 'secret' }],
  ]);
  for (const [code, match] of [['PT409', /Conflito/], ['PGRST202', /indisponivel/], ['42501', /indisponivel/], ['40001', /serialization/]]) {
    await assert.rejects(() => api.housingRead({ rpc: async () => ({ data: null, error: { code, message: 'serialization' } }) }, 1), match);
  }
  await assert.rejects(() => api.housingRead({ rpc: async () => ({ data: null, error: null }) }, 1), /resposta ausente/);
});

test('housing UI: private identity boundary, pending persistence, side-by-side slots, late response cleanup', async () => {
  const React = require('react'), { renderToStaticMarkup } = require('react-dom/server');
  let states = [], cursor = 0, refCursor = 0; const effects = [], refs = [];
  const hooks = { ...React, useState(initial) {
    const i = cursor++; if (!(i in states)) states[i] = initial;
    return [states[i], v => states[i] = typeof v === 'function' ? v(states[i]) : v];
  }, useRef(initial) { return refs[refCursor++] ??= { current: initial }; }, useEffect(fn) { effects.push(fn); } };
  const ctx = { userId: 'a', role: 'broker', errors: {}, loading: false, data: {
    clients: [{ id: 1, broker_id: 'a', name: 'Own client' }, { id: 2, broker_id: 'b', name: 'Foreign client' }],
    properties: [{ id: 1, owner_id: 'a', title: 'Own property' }, { id: 2, owner_id: 'b', title: 'Foreign property' }],
  } };
  const ui = { Panel: ({ children }) => React.createElement('section', null, children),
    Button: props => { const native = { ...props }; delete native.secondary; return React.createElement('button', native); } };
  let resolve; const deferred = new Promise(r => resolve = r);
  const view = compile('components/crm/HousingSimulator.tsx', {
    react: hooks, './Workspace': { useWorkspace: () => ctx }, './UI': ui, '@/lib/supabase': { supabase: {} },
    '@/lib/crm/commission-estimate': money, '@/lib/crm/housing-simulator': { ...api, housingRead: () => deferred },
  }, '\nexports.child=ClientSimulator;exports.session=HousingSession;');
  const render = fn => { cursor = 0; refCursor = 0; return fn(); };
  assert.equal(view.HousingSimulator().key, 'a:broker'); ctx.role = 'manager'; assert.equal(view.HousingSimulator().key, 'a:manager');
  ctx.userId = 'b'; assert.equal(view.HousingSimulator().key, 'b:manager');
  ctx.userId = ''; assert.match(renderToStaticMarkup(view.HousingSimulator()), /Sessao indisponivel/); ctx.userId = 'a';
  assert.match(renderToStaticMarkup(render(view.session)), /Own client/);
  assert.doesNotMatch(renderToStaticMarkup(render(view.session)), /Foreign client/);
  states = []; const html = renderToStaticMarkup(render(() => view.child({ clientId: 1 })));
  assert.match(html, /Gravacao bloqueada/); assert.doesNotMatch(html, /Foreign property/);
  assert.match(html, /Subsidio informado explicitamente/);
  const cleanup = effects.at(-1)(); cleanup(); const before = JSON.stringify(states);
  resolve({ revision: 9, history: [] }); await deferred; await Promise.resolve(); assert.equal(JSON.stringify(states), before);
  const record = { revision: 1, created_at: '2026-12-07T12:00:00Z', property_id: 1, input: base, result: api.housingCalculate(base) };
  states = [{ revision: 1, history: [record] }, [null, null], '', false, false, 24, '', null];
  function find(node, predicate) {
    if (!React.isValidElement(node)) return;
    if (predicate(node)) return node;
    for (const child of React.Children.toArray(node.props.children)) { const found = find(child, predicate); if (found) return found; }
  }
  const tree = render(() => view.child({ clientId: 1 }));
  find(tree, n => n.type === ui.Button && React.Children.toArray(n.props.children).join('') === 'Comparar B').props.onClick();
  assert.equal(states[1][0], null); assert.equal(states[1][1], record);
  assert.match(renderToStaticMarkup(render(() => view.child({ clientId: 1 }))), /Cenario B/);
});

test('housing PostgreSQL: historical fixture + complete 25-migration lineage, actual RPCs and durable reopen', async t => {
  const dir = path.resolve(mkdtempSync(path.join(tmpdir(), 'crm-housing-')));
  let db = new PGlite(dir); let revision = 0; let denialCount = 0;
  const profiles = DEMO_PROFILES;
  async function actor(who, query, args = []) {
    await db.exec(`begin; set local role ${who === 'anon' ? 'anon' : 'authenticated'}`);
    try {
      const p = profiles.find(p => p.alias === who);
      await db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",
        [p?.id || '', JSON.stringify({ sub: p?.id, role: who === 'anon' ? 'anon' : 'authenticated' })]);
      const result = await db.query(query, args); await db.exec('commit'); return result.rows[0]?.r;
    } catch (error) { await db.exec('rollback'); throw error; }
  }
  const rpc = (who, name, args) => actor(who, `select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) r`, args);
  const save = (who, client, property, rev, x, request = randomUUID()) => rpc(who, 'crm_housing_save', [client, property, rev, JSON.stringify(input(x)), request]);
  const read = (who, client, before = null) => rpc(who, 'crm_housing_read', [client, before]);
  const denied = (fn, code = '42501') => assert.rejects(fn, error => { assert.equal(error.code, code); denialCount++; return true; });
  const counts = async () => (await db.query(`select
    (select count(*)::int from crm_housing_versions) versions,
    (select count(*)::int from crm_housing_requests) requests,
    (select count(*)::int from crm_housing_capabilities) capabilities`)).rows[0];
  let first, request;
  try {
    await t.test('load actual historical schema, remaining migrations and all proposed prerequisites without stubs', async () => {
      await db.exec(sql('tests/fixtures/crm-schema-20261019.sql'));
      await db.exec('create role service_role nologin');
      const files = readdirSync('supabase/migrations').filter(f => f.endsWith('.sql')).sort();
      const historical = (await db.query('select version from supabase_migrations.schema_migrations order by version')).rows.map(r => r.version);
      assert.equal(files.length, 25); assert.equal(historical.length, 11);
      assert.deepEqual(files.slice(0, 11).map(f => f.split('_')[0]), historical);
      const remaining = files.slice(11); assert.equal(remaining.length, 14);
      for (const file of remaining) await db.exec(sql(`supabase/migrations/${file}`));
      await db.exec("insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic housing')");
      for (const [i, p] of profiles.entries()) {
        await db.query('insert into auth.users(id,email) values($1,$2)', [p.id, `${p.alias}@example.invalid`]);
        await db.query('insert into user_roles(id,role) values($1,$2)', [p.id, p.role]);
        await db.query('insert into brokers(id,name,active) values($1,$2,true)', [p.id, p.alias]);
        await db.query('insert into clients(id,name,broker_id) values($1,$2,$3)', [i + 1, `Synthetic ${p.alias}`, p.id]);
        await db.query("insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id,workflow_status,publish_on_site) overriding system value values($1,$2,$2,'Fixture','Fixture','casas','200000',$3,$3,'rascunho',false)", [i + 1, `synthetic-${i}`, p.id]);
      }
      for (const file of ['crm_partnerships_v1.sql', 'crm_closing_cases_v1.sql', 'crm_sale_commissions_v1.sql',
        'crm_proposal_workflow_v1.sql', 'crm_sale_commissions_partnership_bridge_v1.sql', 'crm_commercial_module_links_v1.sql',
        'crm_closing_milestones_v1.sql', 'crm_commercial_chain_v1.sql', 'crm_visit_outcomes_v1.sql', 'crm_housing_simulations_v1.sql']) {
        await db.exec(sql(`supabase/proposed/${file}`));
      }
      const role = (await db.query("select prosrc from pg_proc where oid='public.current_user_role()'::regprocedure")).rows[0].prosrc;
      assert.match(role, /disabled_at/); assert.match(role, /banned_until/); // Real auth helpers, not permissive stubs.
    });
    await t.test('save/replay/CAS are append-only and transactional; all complete foreign A/B/G/Admin pairs deny 42501', async () => {
      request = randomUUID(); first = await save('a', 1, 1, 0, base, request); revision = 1;
      assert.deepEqual(await save('a', 1, 1, 0, base, request), first);
      const before = await counts();
      await denied(() => save('a', 1, 1, 0, { ...base, rate: '11' }, request), 'PT409');
      await denied(() => save('a', 1, 1, 0, base), 'PT409');
      assert.deepEqual(await counts(), before);
      // Seed every owner's version first: foreign share/read denials must not
      // accidentally pass because a referenced simulation does not exist yet.
      for (let i = 1; i < profiles.length; i++) assert.equal((await save(profiles[i].alias, i + 1, i + 1, 0, base)).revision, 1);
      for (const [i, profile] of profiles.entries()) {
        assert.equal((await read(profile.alias, i + 1)).history[0].revision, 1);
        for (let j = 0; j < profiles.length; j++) if (j !== i) {
          const who = profile.alias, own = i + 1, foreign = j + 1;
          await denied(() => read(who, foreign));
          await denied(() => save(who, foreign, foreign, 0, base)); // Valid foreign refs even with stale revision.
          await denied(() => save(who, own, foreign, 1, base));
          await denied(() => save(who, foreign, own, 0, base));
          await denied(() => rpc(who, 'crm_housing_share', [foreign, 1, true, 24]));
          await denied(() => rpc(who, 'crm_housing_revoke', [foreign, 1]));
        }
      }
      await denied(() => read('anon', 1)); await denied(() => save('anon', 1, 1, 1, base));
    });
    await t.test('SQL validates all constraints, rejects client outputs and rolls back failed commands', async () => {
      const before = await counts();
      for (const change of invalid) await denied(() => save('a', 1, 1, revision, { ...base, ...change }), '22023');
      for (const change of [{ schedule: [] }, { result: {} }, { assumptions: 'future-version' }, { client_name: 'Must not persist' }]) {
        await denied(() => rpc('a', 'crm_housing_save', [1, 1, revision, JSON.stringify({ ...input(base), ...change }), randomUUID()]), '22023');
      }
      await denied(() => rpc('a', 'crm_housing_save', [1, 1, revision, JSON.stringify(input(base)), null]), '22023');
      assert.deepEqual(await counts(), before);
    });
    await t.test('independent JS/SQL parity: all 10001 annual rates, full SAC/Price schedules and cent boundaries', async () => {
      const rates = (await db.query('select i,round(power(1+i::numeric/10000,1::numeric/12)-1,12)::text rate from generate_series(0,10000) i')).rows;
      for (const row of rates) assert.equal(Number(row.rate), Math.round(Math.expm1(Math.log1p(row.i / 10000) / 12) * 1e12) / 1e12);
      const scenarios = [];
      for (const system of ['SAC', 'PRICE']) {
        for (const rate of ['0', '0.01', '10', '100']) for (const months of [1, 3, 360, 600]) scenarios.push({ ...base, system, rate, months });
        scenarios.push({ ...base, system, property_value: '1.00', downpayment: '0', fgts: '0', rate: '0.50', rate_period: 'monthly', months: 1 });
        scenarios.push({ ...base, system, property_value: '0.05', downpayment: '0', fgts: '0', rate: '0', months: 3 });
        scenarios.push({ ...base, system, property_value: '10000000000', downpayment: '0', fgts: '0', rate: '5', rate_period: 'monthly', months: 600 });
        scenarios.push({ ...base, system, property_value: '50000', rate: '0' });
      }
      for (const x of scenarios) {
        const stored = await save('a', 1, 1, revision++, x), preview = api.housingCalculate(x);
        invariant(stored.result, x.months); assert.equal(stored.input.assumptions, 'housing-v1');
        assert.equal(stored.result.notice, api.HOUSING_NOTICE); assert.equal(stored.result.principal, preview.principal);
        assert.equal(stored.result.monthly_rate, preview.monthly_rate);
        // Documented tolerance is <=1 cent per monetary field; SQL remains authoritative.
        for (let j = 0; j < x.months; j++) for (const k of ['interest', 'amortization', 'payment', 'balance']) {
          assert.ok(Math.abs(preview.schedule[j][k] - stored.result.schedule[j][k]) <= 1, `${x.system}/${x.rate}/${x.months}/${j}/${k}`);
        }
      }
      const h = await read('a', 1); assert.equal(h.revision, revision); assert.equal(h.history.length, 20);
      const all = [...h.history]; let page = h;
      while (page.history.length) { page = await read('a', 1, all.at(-1).revision); all.push(...page.history); }
      assert.deepEqual(all.map(h => h.revision), Array.from({ length: revision }, (_, i) => revision - i));
      assert.deepEqual(all.at(-1), first); assert.equal(new Set(all.map(r => r.revision)).size, revision);
    });
    await t.test('RLS/ACL and immutable triggers prevent raw table/helper access and history mutation', async () => {
      for (const table of ['crm_housing_versions', 'crm_housing_requests', 'crm_housing_capabilities']) {
        const acl = (await db.query("select relrowsecurity rls,has_table_privilege('authenticated',$1,'SELECT,INSERT,UPDATE,DELETE') allowed from pg_class where oid=$1::regclass", [table])).rows[0];
        assert.equal(acl.rls, true); assert.equal(acl.allowed, false);
        await denied(() => actor('a', `select count(*) r from ${table}`));
        await denied(() => actor('anon', `select count(*) r from ${table}`));
      }
      await denied(() => actor('a', 'select crm_private.housing_calculate($1) r', [JSON.stringify(input(base))]));
      await denied(() => db.exec('update crm_housing_versions set revision=9999 where client_id=1'));
      await denied(() => db.exec('delete from crm_housing_versions where client_id=1'));
      await denied(() => db.exec('update crm_housing_requests set response=\'{}\''));
      await denied(() => db.exec('delete from crm_housing_requests'));
    });
    await t.test('explicit opt-in, bounded expiry, minimized public allowlist, token hashing and revocation', async () => {
      for (const args of [[1, 1, false, 24], [1, 1, null, 24], [1, 1, true, 0], [1, 1, true, 169], [1, 1, true, null]]) {
        await denied(() => rpc('a', 'crm_housing_share', args), '22023');
      }
      const cap = await rpc('a', 'crm_housing_share', [1, 1, true, 24]); assert.match(cap.token, /^[a-f0-9]{64}$/);
      const second = await rpc('a', 'crm_housing_share', [1, 1, true, 168]); assert.notEqual(cap.token, second.token);
      const stored = (await db.query('select expires_at>now() and expires_at<=now()+interval \'169 hours\' valid, octet_length(token_hash) bytes from crm_housing_capabilities')).rows;
      assert.ok(stored.every(r => r.valid && r.bytes === 32));
      const publicView = await rpc('anon', 'crm_housing_public', [cap.token]);
      assert.deepEqual(Object.keys(publicView).sort(), ['version', 'notice', 'principal', 'monthly_rate', 'months', 'system', 'first', 'last', 'total_paid'].sort());
      assert.equal(publicView.principal, first.result.principal); assert.equal(publicView.first, first.result.schedule[0].payment);
      assert.equal(publicView.last, first.result.schedule.at(-1).payment); assert.equal(publicView.total_paid, first.result.total_paid);
      for (const secret of ['family_income', 'client_id', 'property_id', 'owner_id', 'input', 'commitment_percent', 'Synthetic']) assert.ok(!JSON.stringify(publicView).includes(secret));
      for (const token of [null, '', 'a'.repeat(64), '../bad', cap.token.toUpperCase()]) await denied(() => rpc('anon', 'crm_housing_public', [token]));
      await rpc('a', 'crm_housing_revoke', [1, 1]); await rpc('a', 'crm_housing_revoke', [1, 1]);
      await denied(() => rpc('anon', 'crm_housing_public', [cap.token])); await denied(() => rpc('anon', 'crm_housing_public', [second.token]));
      const expired = await rpc('a', 'crm_housing_share', [1, 2, true, 1]);
      await db.query("update crm_housing_capabilities set expires_at=now()-interval '1 second' where token_hash=sha256(convert_to($1,'UTF8'))", [expired.token]);
      await denied(() => rpc('anon', 'crm_housing_public', [expired.token]));
    });
    await t.test('disk reopen preserves versions, idempotent requests and capabilities; current authorization still applies', async () => {
      const live = await rpc('a', 'crm_housing_share', [1, 3, true, 1]);
      await db.close(); db = new PGlite(dir);
      assert.equal((await read('a', 1)).revision, revision); assert.deepEqual(await save('a', 1, 1, 0, base, request), first);
      assert.equal((await rpc('anon', 'crm_housing_public', [live.token])).version, 'housing-v1');
      for (const [query, undo] of [
        ['update user_roles set disabled_at=now() where id=$1', 'update user_roles set disabled_at=null where id=$1'],
        ["update auth.users set banned_until=now()+interval '1 day' where id=$1", 'update auth.users set banned_until=null where id=$1'],
        ['update brokers set active=false where id=$1', 'update brokers set active=true where id=$1'],
      ]) {
        await db.query(query, [profiles[0].id]); await denied(() => read('a', 1));
        await denied(() => rpc('anon', 'crm_housing_public', [live.token])); await db.query(undo, [profiles[0].id]);
      }
      await db.exec('update properties set deleted_at=now() where id=1');
      await denied(() => save('a', 1, 1, revision, base)); await denied(() => rpc('anon', 'crm_housing_public', [live.token]));
      assert.equal((await read('a', 1)).history.length, 0); await db.exec('update properties set deleted_at=null where id=1');
      await db.query('update clients set broker_id=$1 where id=1', [profiles[1].id]);
      await denied(() => read('a', 1)); await denied(() => save('a', 1, 1, 0, base, request));
      assert.equal((await read('b', 1)).history.length, 0); await denied(() => rpc('anon', 'crm_housing_public', [live.token]));
    });
    t.diagnostic(`25 migration lineage (11 in historical fixture + 14 executed); ${revision} A versions; ${denialCount} exact SQLSTATE denial assertions; disk reopened`);
  } finally {
    await db.close();
    // Only the unique directory created above may be recursively removed.
    assert.equal(path.dirname(dir), path.resolve(tmpdir())); assert.ok(path.basename(dir).startsWith('crm-housing-'));
    rmSync(dir, { recursive: true, force: true });
  }
});
