import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

function load(path,deps={}) {
 const file=fileURLToPath(new URL(path,import.meta.url)),m=new Module(file);
 const require=createRequire(file);m.require=name=>deps[name]||require(name);
 m._compile(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);
 return m.exports;
}
const {default:Form}=load('../components/CampaignCaptureForm.tsx',{'next/script':{default:()=>null}});
test('Actual form SSR: explicit unchecked consent, labelled bounded contact inputs, no submission before proof',()=>{
 const html=renderToStaticMarkup(createElement(Form,{token:'a'.repeat(64),siteKey:'fixture',contextPrefix:'b'.repeat(32)}));
 assert.match(html,/<input(?=[^>]*name="name")(?=[^>]*required="")(?=[^>]*minLength="2")(?=[^>]*maxLength="160")[^>]*>/);
 assert.match(html,/<input(?=[^>]*name="phone")(?=[^>]*required="")(?=[^>]*minLength="10")(?=[^>]*maxLength="64")[^>]*>/);
 assert.match(html,/<input(?=[^>]*type="checkbox")(?=[^>]*name="consent")(?=[^>]*required="")[^>]*>/);assert.ok(!html.includes('checked=""'));
 assert.match(html,/<button[^>]*type="submit"[^>]*disabled=""/);
 assert.ok(html.includes('role="alert"'));assert.ok(html.includes('Autorizo a Privilege Imóveis'));
});
test('Actual page uses promised params and renders only sanitized metadata or unavailable state',async()=>{
 let mode='ready';
 const {default:Page,metadata}=load('../app/captacao/[token]/page.tsx',{
  'next/image':{default:props=>createElement('img',Object.fromEntries(Object.entries(props).filter(([name])=>name!=='fill'&&name!=='priority')))},
  '@/components/CampaignCaptureForm':{default:Form},
  '@/lib/server/campaign-landing':{loadCampaignLanding:async()=>mode==='ready'?{status:'ready',metadata:{subject:'property',title:'Public house <script>'},siteKey:'fixture',contextPrefix:'b'.repeat(32)}:{status:'disabled'}},
 });
 assert.equal(metadata.robots.index,false);assert.equal(metadata.referrer,'no-referrer');
 let html=renderToStaticMarkup(await Page({params:Promise.resolve({token:'a'.repeat(64)})}));
 assert.ok(html.includes('Public house &lt;script&gt;'));assert.ok(html.includes('<form'));assert.ok(!html.includes('<script>'));
 mode='disabled';html=renderToStaticMarkup(await Page({params:Promise.resolve({token:'a'.repeat(64)})}));
 assert.ok(html.includes('Atendimento indisponível'));assert.ok(!html.includes('<form'));
});
