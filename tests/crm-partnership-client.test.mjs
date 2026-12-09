import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module from 'node:module';
import ts from 'typescript';

const source = readFileSync('lib/crm/partnerships.ts', 'utf8');
function client(response) {
  const calls = [];
  const m = new Module('partnership-test');
  m.require = name => {
    assert.equal(name, '@/lib/supabase');
    return { supabase: { rpc: async (...args) => { calls.push(args); return response; } } };
  };
  m._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, 'partnership-test');
  return { ...m.exports, calls };
}

test('percentage is explicit, optional, exact decimal input, with no default division', () => {
  const api = client({ data: {}, error: null });
  for (const [input, expected] of [['', null], [' ', null], ['0', '0'], ['100', '100'], ['27.35', '27.35']]) assert.equal(api.partnershipPercentage(input), expected);
  for (const input of ['1e2', '10,25', '-1', '100.01', '2.001', 'NaN', 'Infinity', '50%']) assert.throws(() => api.partnershipPercentage(input));
});

test('all mutations use the one authorized RPC with revision/idempotency and null optional percentage', async () => {
  const api = client({ data: { revision: 2 }, error: null });
  await api.changePartnership({ id: 'agreement', action: 'approve', revision: 1, requestId: 'request' });
  assert.deepEqual(api.calls, [['crm_partnership_change', {
    p_id: 'agreement', p_action: 'approve', p_expected_revision: 1, p_request_id: 'request',
    p_property_id: null, p_partner_id: null, p_terms: null, p_percentage: null, p_reason: null,
  }]]);
});

test('missing migration, denied access, PT409 and unavailable data fail closed without retry/fallback', async () => {
  for (const code of ['PGRST202', '42883', '42P01', '42501', 'PT409', '40001']) {
    const api = client({ data: null, error: { code, message: 'Database rejected request' } });
    await assert.rejects(api.partnershipRpc('crm_partnership_list'), /estrutura de banco|Database rejected/);
    assert.equal(api.calls.length, 1);
  }
  await assert.rejects(client({ data: null, error: null }).partnershipRpc('crm_partnership_list'), /indisponivel/);
});

test('bounded API has no property/client RLS changes, native serialization raises, external messages, or client persistence', () => {
  const sql = readFileSync('supabase/proposed/crm_partnerships_v1.sql', 'utf8');
  const ui = readFileSync('components/crm/Partnerships.tsx', 'utf8');
  assert.doesNotMatch(sql, /errcode\s*=\s*'40001'/i);
  assert.match(sql, /Idempotency key conflict' using errcode='PT409'/);
  assert.match(sql, /Stale revision' using errcode='PT409'/);
  assert.doesNotMatch(sql, /alter\s+(table|policy)[^;]*(?:public\.)?(properties|clients)\b/i);
  assert.doesNotMatch(source + ui, /\.from\(|localStorage|sessionStorage|fetch\(|window\.open|whatsapp\.com|wa\.me/);
  assert.match(ui, /key=\{`\$\{ctx.userId\}:\$\{ctx.role\}/);
  assert.match(ui, /alive\.current && token === generation\.current/);
  assert.match(ui, /setSnapshot\(null\)/);
});
