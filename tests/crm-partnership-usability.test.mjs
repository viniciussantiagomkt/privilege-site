import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const partnershipSource = readFileSync('components/crm/Partnerships.tsx', 'utf8');
const shellSource = readFileSync('components/crm/Shell.tsx', 'utf8');
const requireDependency = createRequire(import.meta.url);
const owner = '00000000-0000-4000-8000-000000000001';
const partner = '00000000-0000-4000-8000-000000000002';
const row = { id: '00000000-0000-4000-8000-000000000003', property_id: 7,
  owner_id: owner, partner_id: partner, status: 'pending', version: 2, revision: 3,
  conditions: { terms: 'Condicoes sinteticas', partner_percentage: null } };
const context = { userId: owner, role: 'broker', operations: false, errors: {}, loading: false,
  data: { brokers: [], leads: [], properties: [], clients: [], notifications: [] }, query: '', email: '',
  unreadCount: 0, realtimeStatus: 'SUBSCRIBED' };

function load(source, states, ctx = context) {
  let cursor = 0;
  const m = new Module('usability-render');
  m.require = name => {
    if (name === 'react') return { ...React, useState: initial => [cursor < states.length ? states[cursor++] : initial, () => {}],
      useEffect: () => {}, useCallback: fn => fn, useRef: current => ({ current }) };
    if (name === './Workspace') return { useWorkspace: () => ctx };
    if (name === '@/lib/crm/partnerships') return { partnershipRpc: () => { throw new Error('Unexpected RPC during render'); } };
    if (name === 'next/navigation') return { usePathname: () => '/admin/parcerias' };
    if (name === 'next/link') return { default: ({ children, ...props }) => React.createElement('a', props, children), __esModule: true };
    if (name === 'next/image') return { default: props => React.createElement('img', props), __esModule: true };
    if (name === '@/lib/crm/model') return { initials: () => 'P' };
    if (name === '@/lib/crm/broker-workspace' || name === '@/lib/supabase' || name === './UI') return {};
    return requireDependency(name);
  };
  m._compile(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText, 'usability-render.cjs');
  return m.exports;
}

function renderPartnership({ options = { brokers: [], properties: [] }, status = 'pending', selected = true, operations = false } = {}) {
  const current = { ...row, status };
  const history = { versions: [{ ...row.conditions, version: 2, author_id: partner, created_at: '2026-12-03' }],
    events: [{ id: 1, version: 2, revision: 3, actor_id: 'unknown-actor', action: 'invite', created_at: '2026-12-03' }] };
  const { Partnerships } = load(partnershipSource, [[current], options, [{ ...row.conditions, id: row.id, revision: 3, version: 2 }],
    selected ? current : null, history, null, '', false, false, false], { ...context, operations });
  return renderToStaticMarkup(React.createElement(Partnerships));
}

test('list, detail and history use only known titles and broker names, with translated statuses', () => {
  for (const [status, label] of [['pending', 'Pendente'], ['active', 'Ativa'], ['revoked', 'Revogada']]) {
    const html = renderPartnership({ status, options: { properties: [{ id: 7, title: 'Casa sintetica' }],
      brokers: [{ id: owner, name: 'Captador sintetico' }, { id: partner, name: 'Parceiro sintetico' }] } });
    assert.match(html, /Casa sintetica/);
    assert.match(html, /Captador sintetico/);
    assert.match(html, /Parceiro sintetico/);
    assert.ok(html.includes(label));
    assert.match(html, /Versao 2 \/ Revisao 3/);
    for (const id of [owner, partner, row.id, 'unknown-actor']) assert.ok(!html.includes(id));
    assert.ok(!html.includes(`>${status}`));
  }
});

test('missing or blank permitted options get neutral references without raw identities', () => {
  for (const options of [{ brokers: [], properties: [] }, { brokers: [{ id: partner, name: ' ' }], properties: [{ id: 7, title: ' ' }] }]) {
    const html = renderPartnership({ options });
    assert.match(html, /Imovel #7/);
    assert.match(html, /Voce/);
    assert.match(html, /Parceiro \(nome indisponivel\)/);
    assert.match(html, /Participante \(nome indisponivel\)/);
    assert.ok(!html.includes(partner));
    assert.ok(!html.includes(owner));
  }
  assert.match(renderPartnership({ operations: true, selected: false }), /Acordo 1/);
  assert.ok(!renderPartnership({ operations: true, selected: false }).includes(row.id));
});

test('collapsed sidebar controls retain explicit accessible names and tooltips', () => {
  for (const operations of [false, true]) {
    const { CrmShell, NAV } = load(shellSource, [true, false, false, false], { ...context, operations });
    const html = renderToStaticMarkup(React.createElement(CrmShell, null, 'Conteudo'));
    assert.match(html, /crm-collapsed/);
    for (const label of ['Expandir menu', 'Sair da conta', 'Ver site público']) {
      assert.ok(html.includes(`aria-label="${label}"`));
      assert.ok(html.includes(`title="${label}"`));
    }
    for (const nav of NAV.filter(n => operations || n.href !== '/admin/analytics')) {
      const label = operations && nav.href === '/admin/leads' ? 'Leads e atribuição'
        : operations && nav.href === '/admin/equipe' ? 'Supervisão da equipe' : nav.label;
      assert.ok(html.includes(`aria-label="${label}"`));
    }
  }
  assert.match(shellSource, /supabase.auth.signOut\(\)/);
  assert.match(shellSource, /setCollapsed\(!collapsed\)/);
});

test('presentation changes add no broad reads or persistence and preserve typed status coverage', () => {
  assert.match(partnershipSource, /Record<Partnership\["status"\], string>/);
  assert.doesNotMatch(partnershipSource, /\.from\(|fetch\(|localStorage|sessionStorage/);
  assert.deepEqual([...partnershipSource.matchAll(/partnershipRpc<[^\n]*?\("([^"]+)"/g)].map(m => m[1]).sort(),
    ['crm_partnership_history', 'crm_partnership_list', 'crm_partnership_options', 'crm_partnership_review_queue', 'crm_partnership_share'].sort());
});
