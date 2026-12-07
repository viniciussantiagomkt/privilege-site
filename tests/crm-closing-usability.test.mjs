import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
function compile(file, deps = {}) {
  const m = new Module(file);
  m.require = name => Object.hasOwn(deps, name) ? deps[name] : require(name);
  m._compile(ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, file);
  return m.exports;
}
const api = compile('lib/crm/closing-cases.ts');
const row = { id: 'case-a', owner_id: 'a', proposal_id: 1, client_id: 2, property_id: 3,
  kind: 'financiamento', phase: 'coleta', due_at: '2026-12-03T12:00:00Z', revision: 1, created_at: '2026-12-01' };
function context() {
  return { userId: 'a', role: 'broker', loading: false, errors: {}, data: {
    proposals: [{ id: 1, broker_id: 'a', client_id: 2, property_id: 3 }],
    clients: [{ id: 2, broker_id: 'a', name: 'Cliente sintetico' }],
    properties: [{ id: 3, owner_id: 'a', title: 'Casa sintetica' }],
  } };
}
function harness({ ctx = context(), rows = [row], more = false, ready = true, detail = null, list = async () => rows } = {}) {
  let cursor = 0;
  const slots = [rows, detail, false, ready, '', more, '', ''];
  const refs = [];
  let refCursor = 0;
  const effects = [];
  const ui = {
    Panel: ({ children }) => React.createElement('section', null, children),
    Button: props => { const native = { ...props }; delete native.secondary; return React.createElement('button', native); },
  };
  const { ClosingCases } = compile('components/crm/ClosingCases.tsx', {
    react: { ...React, useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    }, useRef(initial) { const index = refCursor++; return refs[index] ??= { current: initial }; },
    useEffect: effect => effects.push(effect) },
    './Workspace': { useWorkspace: () => ctx }, './UI': ui,
    './ClosingMilestones': { ClosingMilestones: () => null },
    './HousingSimulator': { HousingSimulator: () => null },
    '@/lib/supabase': { supabase: {} }, '@/lib/crm/closing-cases': { ...api, listClosingCases: list },
  });
  function boundary() { return ClosingCases(); }
  function tree() { cursor = 0; refCursor = 0; const element = boundary(); return element.type(element.props); }
  return { ctx, slots, effects, boundary, tree, html: () => renderToStaticMarkup(tree()) };
}
function find(tree, predicate) {
  if (!React.isValidElement(tree)) return;
  if (predicate(tree)) return tree;
  for (const child of React.Children.toArray(tree.props.children)) {
    const result = find(child, predicate);
    if (result) return result;
  }
}

test('own known labels appear in proposal picker, list and detail, safely escaped', () => {
  const h = harness({ detail: { case: row, items: [], history: [] } });
  const html = h.html();
  assert.equal(html.split('Proposta #1 · Cliente sintetico · Casa sintetica').length - 1, 3);
  h.ctx.data.clients[0].name = '<script>private</script>';
  assert.match(h.html(), /&lt;script&gt;private&lt;\/script&gt;/);
});

test('foreign, unavailable, blank and unloaded references never supply private labels', () => {
  for (const change of [
    ctx => { ctx.data.proposals[0].broker_id = 'b'; },
    ctx => { ctx.data.clients[0].broker_id = 'b'; ctx.data.properties[0].owner_id = 'b'; },
    ctx => { ctx.errors = { clients: 'denied', properties: 'denied' }; },
    ctx => { ctx.errors.proposals = 'denied'; },
    ctx => { ctx.loading = true; },
    ctx => { ctx.data.proposals = []; },
    ctx => { ctx.data.clients[0].name = ' '; ctx.data.properties[0].title = ' '; },
  ]) {
    const ctx = context(); change(ctx);
    const html = harness({ ctx }).html();
    assert.match(html, /Proposta #1/);
    assert.doesNotMatch(html, /Cliente sintetico|Casa sintetica/);
  }
  assert.doesNotMatch(harness({ rows: [{ ...row, owner_id: 'b' }] }).html().split('</form>')[1], /Cliente sintetico|Casa sintetica/);
});

test('phase and type filters combine on loaded rows and retain truthful pagination coverage', () => {
  const h = harness({ rows: [row, { ...row, id: 'case-b', proposal_id: 9, phase: 'analise', kind: 'documentacao' }], more: true });
  let tree = h.tree();
  find(tree, e => e.type === 'select' && e.props.value === '' && e.props.children[0].props.children === 'Todas as fases')
    .props.onChange({ target: { value: 'analise' } });
  assert.match(h.html(), /1 exibidos de 2 casos carregados/);
  tree = h.tree();
  find(tree, e => e.type === 'select' && e.props.children[0]?.props.children === 'Todos os tipos')
    .props.onChange({ target: { value: 'financiamento' } });
  const html = h.html();
  assert.match(html, /0 exibidos de 2 casos carregados/);
  assert.match(html, /Nenhum caso carregado corresponde aos filtros/);
  assert.match(html, /Cobertura parcial/);
  assert.match(html, /Filtros aplicados apenas aos carregados/);
  assert.match(html, /Mais casos/);
  assert.doesNotMatch(html, /Nenhum caso disponivel/);
});

test('pagination uses last loaded row rather than filtered rows and reports exhausted coverage', async () => {
  const last = { ...row, id: 'last', phase: 'analise' };
  let cursor;
  const h = harness({ rows: [row, last], more: true, list: async (_client, before) => { cursor = before; return []; } });
  h.slots[6] = 'coleta';
  await find(h.tree(), e => e.props.children === 'Mais casos').props.onClick();
  assert.equal(cursor.id, 'last');
  assert.match(h.html(), /1 exibidos de 2 casos carregados/);
  assert.match(h.html(), /Fim da lista carregada/);
  assert.doesNotMatch(h.html(), /Cobertura parcial|Mais casos/);
});

test('loading/failure never advertises a zero count as a successful result', () => {
  const h = harness({ ready: false, rows: [] });
  assert.doesNotMatch(h.html(), /exibidos de|Nenhum caso disponivel|Fim da lista/);
  assert.match(harness({ rows: [] }).html(), /0 exibidos de 0 casos carregados/);
});

test('failed refresh clears private cases and coverage without fabricating an empty success', async () => {
  const h = harness({ more: true, list: async () => { throw new Error('backend unavailable'); } });
  await find(h.tree(), e => e.props.children?.[1] === ' Atualizar').props.onClick();
  const html = h.html();
  assert.match(html, /backend unavailable/);
  assert.doesNotMatch(html, /exibidos de|Nenhum caso disponivel|Fim da lista/);
  assert.deepEqual(h.slots[0], []);
  assert.equal(h.slots[3], false);
});

test('identity and role remount private filter state; invalid session unmounts and ignores late list', async () => {
  let resolve;
  const h = harness({ rows: [], ready: false, list: () => new Promise(done => { resolve = done; }) });
  const firstKey = h.boundary().key;
  h.ctx.role = 'manager';
  assert.notEqual(h.boundary().key, firstKey);
  h.ctx.userId = 'b';
  assert.equal(h.boundary().key, 'b:manager');
  h.tree();
  const cleanup = h.effects[0]();
  cleanup();
  resolve([row]);
  await Promise.resolve();
  assert.deepEqual(h.slots[0], []);
  h.ctx.errors.session = 'expired';
  const html = renderToStaticMarkup(h.boundary());
  assert.match(html, /Sessao indisponivel/);
  assert.doesNotMatch(html, /Cliente sintetico|Casa sintetica|Filtros|Criar caso/);
});
