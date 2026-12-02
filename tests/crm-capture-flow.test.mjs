import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import ts from "typescript";

const require = Module.createRequire(import.meta.url);
function compile(file, dependencies = {}, expose = "") {
  const mod = new Module(file);
  mod.require = name => name in dependencies ? dependencies[name] : require(name);
  mod._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText + expose, file);
  return mod.exports;
}
const flow = compile("lib/crm/capture-flow.ts");
const property = { id: 17, broker_id: "a", workflow_status: "rascunho" };
test("resume requires identity, authorized draft and non-archived property", () => {
  assert.equal(flow.canResumeCapture(property, "a", false), true);
  assert.equal(flow.canResumeCapture(property, "b", false), false);
  assert.equal(flow.canResumeCapture(property, "", true), false);
  assert.equal(flow.canResumeCapture(property, "manager", true), true);
  for (const patch of [{ deleted_at: "2026-12-01" }, { workflow_status: "aprovado" }, { workflow_status: "pendente" }]) {
    assert.equal(flow.canResumeCapture({ ...property, ...patch }, "a", true), false);
  }
});
test("owner completion requires own contact, owner type and explicit owner relation", () => {
  const data = { clients: [
    { id: 1, broker_id: "a", contact_type: "proprietario" },
    { id: 2, broker_id: "a", contact_type: "ambos" },
    { id: 3, broker_id: "b", contact_type: "proprietario" },
    { id: 4, broker_id: "a", contact_type: "cliente" },
  ], crm_contact_links: [
    { property_id: 17, contact_id: 1, relation: "interesse" },
    { property_id: 17, contact_id: 2, relation: "proprietario" },
    { property_id: 17, contact_id: 3, relation: "proprietario" },
    { property_id: 17, contact_id: 4, relation: "proprietario" },
  ] };
  assert.deepEqual(flow.captureOwners(data, "a").map(c => c.id), [1, 2]);
  assert.deepEqual(flow.linkedCaptureOwners(17, data, "a").map(c => c.id), [2]);
  assert.deepEqual(flow.captureOwners(data, ""), []);
});

// Execute the real PropertyForm handlers with isolated hooks and a local-only provider double.
function formHarness(initialData, mediaFailure = false) {
  let cursor = 0;
  const slots = [], effects = [], writes = [], saved = [];
  const react = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }]; },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial }; },
    useMemo(fn) { return fn(); },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || deps.some((v, j) => v !== slots[i][j])) { slots[i] = deps; effects.push(fn); } },
  };
  const provider = {
    auth: { getUser: async () => ({ data: { user: { id: "a" } } }) },
    rpc: async name => ({ data: name === "current_user_role" ? "broker" : [], error: name === "crm_save_property_media" && mediaFailure ? { message: "synthetic media failure" } : null }),
    from(table) {
      let payload;
      const query = {
        insert(value) { payload = value; writes.push({ table, mode: "insert", payload }); return query; },
        update(value) { payload = value; writes.push({ table, mode: "update", payload }); return query; },
        eq() { return query; }, select() { return query; },
        single: async () => ({ data: { ...payload, id: initialData?.id || 17, property_code: "SYN-17" }, error: null }),
      };
      return query;
    },
  };
  const { PropertyForm } = compile("components/PropertyForm.tsx", {
    react,
    "@/lib/supabase": { supabase: provider },
    "@/lib/property-filters": { propertyCategories: [{ value: "casas", label: "Casas" }] },
    "@/components/PropertyMap": { PropertyMap: () => null },
    "@/lib/preview-media": { isIsolatedMediaPreview: () => true, previewMediaSource: value => value },
    "next/image": () => null,
  });
  function render() { cursor = 0; const tree = PropertyForm({ capture: true, initialData, onSaved: row => saved.push(row) }); for (const effect of effects.splice(0)) effect(); return tree; }
  const settle = async () => { await new Promise(resolve => setImmediate(resolve)); return render(); };
  return { render, settle, writes, saved, recoverMedia() { mediaFailure = false; } };
}
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)];
}
test("short capture saves through existing handler as private draft with stable response", async () => {
  const h = formHarness({ broker_id: "a" });
  h.render(); let tree = await h.settle();
  for (const [label, value] of [["Título do imóvel", "Casa sintetica"], ["Cidade", "Cidade Teste"], ["Localização salva", "Bairro Teste"]]) {
    const field = nodes(tree).find(n => n.props?.label === label);
    field.props.children.props.onChange({ target: { value } }); tree = h.render();
  }
  await tree.props.onSubmit({ preventDefault() {} });
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].payload.title, "Casa sintetica");
  assert.equal(h.writes[0].payload.workflow_status, "rascunho");
  assert.equal(h.writes[0].payload.publish_on_site, false);
  assert.equal(h.writes[0].payload.presentation_enabled, false);
  assert.equal(h.saved[0].property_code, "SYN-17");
});
test("media failure does not advance; retry updates confirmed property instead of reinserting", async () => {
  const h = formHarness({ title: "Casa sintetica", location: "Local sintetico", broker_id: "a" }, true);
  h.render(); let tree = await h.settle();
  await tree.props.onSubmit({ preventDefault() {} });
  assert.equal(h.saved.length, 0);
  h.recoverMedia(); tree = h.render();
  await tree.props.onSubmit({ preventDefault() {} });
  assert.deepEqual(h.writes.map(w => w.mode), ["insert", "update"]);
  assert.equal(h.saved.length, 1);
});
test("short mode preserves full fields and media; existing save does not rewrite workflow", async () => {
  const h = formHarness({ id: 17, title: "Casa sintetica", location: "Local", broker_id: "a", description: "Preservar", price: "R$ 100,00", images: ["https://example.invalid/photo.webp"], videos: ["https://example.invalid/video"], external_url: "https://example.invalid/ficha" });
  h.render(); const tree = await h.settle();
  await tree.props.onSubmit({ preventDefault() {} });
  const payload = h.writes[0].payload;
  assert.equal(h.writes[0].mode, "update");
  assert.equal(payload.description, "Preservar");
  assert.deepEqual(payload.images, ["https://example.invalid/photo.webp"]);
  assert.deepEqual(payload.videos, ["https://example.invalid/video"]);
  assert.equal(payload.external_url, "https://example.invalid/ficha");
  assert.equal("workflow_status" in payload, false);
  assert.equal("publish_on_site" in payload, false);
});

function wizardHarness(property = null) {
  let cursor = 0;
  const slots = [], writes = [];
  const PropertyForm = () => null, ClientEditor = () => null;
  const Button = () => null, Modal = () => null;
  const ctx = {
    userId: "a", role: "broker", operations: false, loading: false, busy: false, errors: {},
    data: { properties: property ? [property] : [], clients: [{ id: 1, name: "Proprietaria sintetica", broker_id: "a", contact_type: "proprietario" }], crm_contact_links: [] },
    reload: async () => {}, setNotice() {},
    async run(action) { const result = await action(); return !result.error; },
  };
  const provider = { from(table) { let payload; const query = {
    insert(value) { payload = value; writes.push({ table, ...value }); return query; },
    select() { return query; },
    async single() { ctx.data.crm_contact_links.push({ id: 1, ...payload }); return { data: { id: 1 }, error: null }; },
  }; return query; } };
  const { CaptureFlow } = compile("components/crm/Properties.tsx", {
    react: {
      useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }]; },
      useEffect() {},
    },
    "next/image": () => null,
    "@/lib/crm/marketing": {}, "./ShareComposer": {}, "./useEntityIntent": {},
    "@/lib/supabase": { supabase: provider }, "@/components/PropertyForm": { PropertyForm },
    "./ClientEditor": { ClientEditor }, "@/lib/crm/capture-flow": flow,
    "@/lib/preview-media": {}, "./Workspace": { useWorkspace: () => ctx },
    "./UI": { Button, Modal }, "@/lib/crm/model": {}, "./PortfolioTools": {},
    "@/lib/crm/operations": { captureGaps: () => ["Fotos pendentes"] },
  }, "\nexports.CaptureFlow = CaptureFlow;");
  let closed = false;
  return { ctx, writes, PropertyForm, ClientEditor, Button, Modal,
    render() { cursor = 0; return CaptureFlow({ property, onClose() { closed = true; } }); },
    get closed() { return closed; },
  };
}
function button(tree, label) { return nodes(tree).find(n => n.props?.children === label); }
test("guided journey confirms property then owner link, complements and resumes same record", async () => {
  const h = wizardHarness();
  let tree = h.render();
  const savedProperty = { ...property, title: "Casa sintetica", property_code: "SYN-17" };
  h.ctx.data.properties.push(savedProperty);
  nodes(tree).find(n => n.type === h.PropertyForm).props.onSaved(savedProperty);
  tree = h.render();
  nodes(tree).find(n => n.type === "select").props.onChange({ target: { value: "1" } });
  tree = h.render();
  await nodes(tree).find(n => n.type === "form").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(h.writes, [{ table: "crm_contact_links", contact_id: 1, property_id: 17, relation: "proprietario" }]);
  tree = h.render(); button(tree, "Continuar").props.onClick(); tree = h.render();
  const editor = nodes(tree).find(n => n.type === h.PropertyForm);
  assert.equal(editor.props.initialData.id, 17);
  editor.props.onSaved({ ...savedProperty, description: "Complementacao sintetica" });
  tree = h.render(); button(tree, "Fechar captação").props.onClick();
  assert.equal(h.closed, true);
  const resumed = wizardHarness(savedProperty);
  resumed.ctx.data.crm_contact_links = [...h.ctx.data.crm_contact_links];
  assert.equal(flow.linkedCaptureOwners(17, resumed.ctx.data, "a").length, 1);
  assert.ok(button(resumed.render(), "Continuar"));
});
test("failed contact/link loading and lost property access fail closed", () => {
  const h = wizardHarness(property);
  h.ctx.errors.clients = "synthetic failure";
  let tree = h.render();
  assert.equal(nodes(tree).some(n => n.type === "form"), false);
  h.ctx.errors = {}; h.ctx.data.properties = [];
  tree = h.render();
  assert.equal(nodes(tree).some(n => n.type === h.PropertyForm || n.type === h.ClientEditor), false);
  assert.equal(button(tree, "Continuar"), undefined);
});
test("existing contact completion reuses ClientEditor without implicit ownership conversion", () => {
  const h = wizardHarness(property);
  h.ctx.data.clients.push({ id: 2, name: "Comprador sintetico", broker_id: "a", contact_type: "cliente" });
  let tree = h.render();
  nodes(tree).find(n => n.props?.["aria-label"] === "Completar contato existente").props.onChange({ target: { value: "2" } });
  tree = h.render();
  const editor = nodes(tree).find(n => n.type === h.ClientEditor);
  assert.equal(editor.props.contact.id, 2);
  editor.props.onSaved(2); tree = h.render();
  assert.equal(button(tree, "Vincular proprietário").props.disabled, true);
  assert.equal(h.writes.length, 0);
});
