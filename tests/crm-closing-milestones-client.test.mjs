import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import ts from 'typescript';
const require=Module.createRequire(import.meta.url);
function compile(file,deps={}) {
 const m=new Module(file); m.require=n=>Object.hasOwn(deps,n)?deps[n]:require(n);
 m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);
 return m.exports;
}
const api=compile('lib/crm/closing-milestones.ts');
test('milestone RPC contracts and PT409 translation without serialization remapping',async()=>{
 const payload={action:'initialize',case_id:'case',revision:0};
 const calls=[];
 const client={rpc:async(name,args)=>{calls.push([name,args]);return {data:{revision:1},error:null};}};
 await api.readClosingMilestones(client,'case'); await api.commandClosingMilestones(client,payload,'request');
 assert.deepEqual(calls,[['crm_closing_milestones_read',{p_case:'case'}],['crm_closing_milestones_command',{p_request:'request',p_payload:payload}]]);
 await assert.rejects(()=>api.readClosingMilestones({rpc:async()=>({data:null,error:null})},'case'),/resposta ausente/);
 await assert.rejects(()=>api.commandClosingMilestones({rpc:async()=>({data:null,error:{code:'PT409',message:'conflict'}})},payload,'request'),/Conflito de revisao/);
 await assert.rejects(()=>api.commandClosingMilestones({rpc:async()=>({data:null,error:{code:'40001',message:'serialization failure'}})},payload,'request'),/serialization failure/);
});
test('milestone UI fails closed on first render and session loss',()=>{
 const react=require('react'),{renderToStaticMarkup}=require('react-dom/server');
 const ctx={userId:'a',role:'broker',errors:{}};
 const ui={Panel:({children})=>react.createElement('section',null,children),Button:props=>{const p={...props};delete p.secondary;return react.createElement('button',p);}};
 const {ClosingMilestones}=compile('components/crm/ClosingMilestones.tsx',{'./Workspace':{useWorkspace:()=>ctx},'./UI':ui,'@/lib/supabase':{supabase:{}},'@/lib/crm/closing-milestones':api});
 const render=()=>renderToStaticMarkup(react.createElement(ClosingMilestones,{caseId:'case'}));
 assert.match(render(),/Carregando marcos/); assert.match(render(),/disabled/);
 assert.doesNotMatch(render(),/type="file"|Iniciar marcos|Registrar/);
 ctx.userId=null; assert.match(render(),/Sessao indisponivel/);
});
