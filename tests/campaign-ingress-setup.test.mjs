import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
function load(path,deps={}) {
 const file=fileURLToPath(new URL(path,import.meta.url)),m=new Module(file),require=createRequire(file);
 m.require=name=>deps[name]||require(name);
 m._compile(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);return m.exports;
}
const model=load('../lib/crm/campaign-ingress-setup.ts');
const campaign={id:12,owner_id:'owner',scope:'company',name:'Fixture',status:'active',objective:'leads',platform:'organic',entry_channel:'site',routing:'broker',destination_broker_id:'broker',property_id:null,development_id:null};
const origin='https://landing.example.invalid',bindingId=randomUUID();
const row={id:bindingId,campaign_id:12,mode:'configured_owner',follow_up:false,created_at:new Date().toISOString(),expires_at:new Date(Date.now()+86400000).toISOString(),revoked_at:null};
const owner={userId:'owner',role:'admin',operations:true,loading:false};
const rpcResult=data=>({data,error:null});

test('Browser crypto: 256-bit token, SHA256 only in RPC, secure origin and bounded expiry, no fake successful link',async()=>{
 let calls=[];
 const rpc=async(name,args)=>{calls.push({name,args});return rpcResult(bindingId);};
 const input={origin,days:30,followUp:false};
 const link=await model.createBrowserLandingBinding(rpc,campaign,input,webcrypto);
 const token=new URL(link.url).pathname.split('/').pop();assert.match(token,/^[a-f0-9]{64}$/);
 assert.equal(calls[0].args.capability_hash,createHash('sha256').update(token).digest('hex'));
 assert.ok(!JSON.stringify(calls).includes(token));assert.equal(calls[0].args.distribution_mode,'configured_owner');
 assert.equal((await model.createBrowserLandingBinding(rpc,campaign,input,webcrypto)).url===link.url,false);
 const count=calls.length;
 for(const extra of [{days:0},{days:91},{days:1.5},{origin:'http://untrusted.invalid'},{origin:origin+'/path'},{origin:origin+'/'}])await assert.rejects(model.createBrowserLandingBinding(rpc,campaign,{...input,...extra},webcrypto));
 await assert.rejects(model.createBrowserLandingBinding(rpc,{...campaign,status:'paused'},input,webcrypto));assert.equal(calls.length,count);
 await assert.rejects(model.createBrowserLandingBinding(async()=>({data:null,error:{message:'PRIVATE'}}),campaign,input,webcrypto),e=>!e.message.includes('PRIVATE'));
 await assert.rejects(model.createBrowserLandingBinding(async()=>{throw Error('PRIVATE');},campaign,input,webcrypto),e=>!e.message.includes('PRIVATE'));
});
test('Owner gate and fixed metadata-only Meta RPC; list/revoke validate persisted records',async()=>{
 assert.equal(model.canConfigureIngress(campaign,'owner','admin',true),true);
 for(const [id,role,ops] of [['other','admin',true],['owner','broker',false],['','manager',true]])assert.equal(model.canConfigureIngress(campaign,id,role,ops),false);
 let saved;
 await model.saveMetaIngress(async(name,args)=>{saved={name,args};return rpcResult(null);},{...campaign,platform:'meta',entry_channel:'native_form'},{pageId:'123',formId:'456',enabled:false,followUp:false});
 assert.deepEqual(saved,{name:'crm_bind_meta_leads',args:{target_campaign:12,page_id:'123',form_id:'456',distribution_mode:'configured_owner',follow_up:false,enabled:false}});
 await assert.rejects(model.saveMetaIngress(async()=>{throw Error('must not call');},{...campaign,platform:'meta',entry_channel:'native_form'},{pageId:'https://bad',formId:'2',enabled:true,followUp:false}));
 const rows=await model.listLandingBindings(async()=>rpcResult([{...row,token_hash:'must-not-render'}]),12);assert.deepEqual(rows,[row]);
 for(const data of [null,[{...row,campaign_id:99}],[{...row,expires_at:'bad'}],[row,row]])await assert.rejects(model.listLandingBindings(async()=>rpcResult(data),12));
 let revoked;await model.revokeLandingBinding(async(name,args)=>{revoked={name,args};return rpcResult(null);},bindingId);
 assert.deepEqual(revoked,{name:'crm_revoke_landing_binding',args:{target_binding:bindingId}});
 await assert.rejects(model.revokeLandingBinding(async()=>rpcResult(null),'invalid'));
});

const Button=({children,onClick,type='button',disabled})=>React.createElement('button',{onClick,type,disabled},children);
const Badge=({children})=>React.createElement('span',{},children);
const ui={'./UI':{Button,Badge},'@/lib/crm/campaign-ingress-setup':model};
test('Actual owner component SSR hides other owners, contains no credentials, and defaults both opt-ins off',()=>{
 const render=(ctx,c=campaign)=>{
  const {CampaignIngressSetup}=load('../components/crm/CampaignIngressSetup.tsx',{...ui,'./Workspace':{useWorkspace:()=>ctx},'@/lib/supabase':{supabase:{rpc:()=>{throw Error('No SSR RPC');}}}});
  return renderToStaticMarkup(React.createElement(CampaignIngressSetup,{campaign:c,landingOrigin:origin}));
 };
 assert.equal(render({...owner,userId:'other'}),'');assert.equal(render({...owner,loading:true}),'');
 const html=render(owner);assert.ok(html.includes('Novo link de captação'));assert.ok(html.includes('Consultando vínculos'));assert.ok(!html.includes('checked=""'));
 for(const text of ['type="password"','access_token','service_role','app_secret','Não foi possível consultar'])assert.ok(!html.includes(text));
 const meta=render(owner,{...campaign,platform:'meta',entry_channel:'native_form'});assert.ok(meta.includes('ID da página'));assert.ok(meta.includes('ID do formulário'));assert.ok(!meta.includes('Novo link de captação'));
 const paused=render(owner,{...campaign,status:'paused'});assert.ok(!paused.includes('<form'));assert.ok(paused.includes('Vínculos de landing'));
});

// Execute actual component handlers with isolated hook state and mocked authenticated RPC.
test('Actual handlers create/copy/revoke only confirmed binding; double-submit lock; refresh failure is not empty success',async()=>{
 let index=0,slots=[],effects=[],cleanups=[],tree,calls=[],persisted=[],failList=false,copied='';
 const hooks={...React,useId:()=>{index++;return 'fixture';},useCallback:fn=>{index++;return fn;},
  useState:initial=>{const i=index++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];},
  useRef:initial=>{const i=index++;return slots[i]||=( {current:initial} );},
  useEffect:fn=>{const i=index++;if(!(i in slots)){slots[i]=true;effects.push(fn);}}};
 const rpc=async(name,args)=>{calls.push({name,args});if(name==='crm_list_landing_bindings')return failList?{data:null,error:{message:'PRIVATE'}}:rpcResult([...persisted]);if(name==='crm_create_landing_binding'){persisted=[row];return rpcResult(bindingId);}if(name==='crm_revoke_landing_binding'){persisted=[{...row,revoked_at:new Date().toISOString()}];return rpcResult(null);}throw Error('Unexpected RPC');};
 const {CampaignIngressSetup}=load('../components/crm/CampaignIngressSetup.tsx',{...ui,react:hooks,'./Workspace':{useWorkspace:()=>owner},'@/lib/supabase':{supabase:{rpc}}});
 const render=()=>{index=0;const outer=CampaignIngressSetup({campaign,landingOrigin:origin});tree=outer.type(outer.props);for(const effect of effects.splice(0))cleanups.push(effect());return tree;};
 const nodes=(node,predicate)=>{if(!node||typeof node!=='object')return [];if(Array.isArray(node))return node.flatMap(n=>nodes(n,predicate));return [...(predicate(node)?[node]:[]),...nodes(node.props?.children,predicate)];};
 const tick=()=>new Promise(resolve=>setTimeout(resolve,25));
 const OriginalFormData=globalThis.FormData, navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 try{
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{writeText:async value=>{copied=value;}}}});
  render();await tick();render();assert.equal(calls.length,1);assert.equal(calls[0].name,'crm_list_landing_bindings');
  const form=nodes(tree,n=>n.type==='form')[0];
  globalThis.FormData=class{get(key){return key==='days'?'30':null;}};
  form.props.onSubmit({preventDefault(){},currentTarget:{}});form.props.onSubmit({preventDefault(){},currentTarget:{}});
  globalThis.FormData=OriginalFormData;
  await tick();render();assert.equal(calls.filter(c=>c.name==='crm_create_landing_binding').length,1);
  const link=nodes(tree,n=>n.type==='input'&&n.props.readOnly)[0].props.value;assert.match(link,/\/captacao\/[a-f0-9]{64}$/);
  const copy=nodes(tree,n=>n.type===Button&&n.props.children?.some?.(v=>typeof v==='string'&&v.includes('Copiar')))[0];copy.props.onClick();await tick();assert.equal(copied,link);
  render();nodes(tree,n=>n.props?.title==='Revogar vínculo')[0].props.onClick();render();
  const confirm=nodes(tree,n=>n.type===Button&&n.props.children?.some?.(v=>typeof v==='string'&&v.includes('Confirmar revogação')))[0];confirm.props.onClick();await tick();render();
  assert.equal(calls.filter(c=>c.name==='crm_revoke_landing_binding').length,1);assert.equal(nodes(tree,n=>n.type==='input'&&n.props.readOnly).length,0);
  failList=true;nodes(tree,n=>n.props?.title==='Atualizar vínculos')[0].props.onClick();await tick();render();
  assert.ok(nodes(tree,n=>n.props?.role==='alert').length);assert.equal(nodes(tree,n=>n.type==='li').length,0);
 }finally{globalThis.FormData=OriginalFormData;if(navigatorDescriptor)Object.defineProperty(globalThis,'navigator',navigatorDescriptor);else delete globalThis.navigator;for(const cleanup of cleanups)cleanup?.();}
});
