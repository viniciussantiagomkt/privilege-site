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
const api=compile('lib/crm/closing-cases.ts');
test('client uses only exact RPCs; missing backend fails closed without fake persistence',async()=>{
 const calls=[];
 const client={rpc:async(name,args)=>{calls.push({name,args});return {data:null,error:{message:'RPC missing'}};}};
 for(const action of [()=>api.listClosingCases(client),()=>api.closingDetail(client,'case'),()=>api.closingCommand(client,{action:'phase'},'request'),()=>api.closingFollowups(client)]) await assert.rejects(action,/indisponivel.*RPC missing/);
 assert.deepEqual(calls.map(c=>c.name),['crm_closing_list','crm_closing_detail','crm_closing_command','crm_closing_followups']);
 assert.deepEqual(calls[2].args,{p_request:'request',p_payload:{action:'phase'}});
 await assert.rejects(()=>api.listClosingCases({rpc:async()=>({data:null,error:null})}),/resposta ausente/);
 assert.deepEqual(await api.listClosingCases({rpc:async()=>({data:[],error:null})}),[]);
});
test('list pagination uses stable timestamp and UUID cursor',async()=>{
 const before={id:'id',created_at:'date'};
 await api.listClosingCases({rpc:async(name,args)=>{assert.equal(name,'crm_closing_list');assert.deepEqual(args,{p_before:'date',p_before_id:'id'});return {data:[],error:null};}},before);
});
test('UI initial state is fail-closed and exposes no upload or assignment fields',()=>{
 const react=require('react'), {renderToStaticMarkup}=require('react-dom/server');
 const ui={Panel:({children})=>react.createElement('section',null,children),Button:props=>{const native={...props};delete native.secondary;return react.createElement('button',native);}};
 const ctx={userId:'a',role:'broker',data:{proposals:[],clients:[],properties:[]},errors:{},loading:false};
 const {ClosingCases}=compile('components/crm/ClosingCases.tsx',{'./HousingSimulator':{HousingSimulator:()=>null},'./ClosingMilestones':{ClosingMilestones:()=>null},'./Workspace':{useWorkspace:()=>ctx},'./UI':ui,'@/lib/supabase':{supabase:{}},'@/lib/crm/closing-cases':api});
 const html=renderToStaticMarkup(react.createElement(ClosingCases));
 assert.match(html,/<fieldset disabled/);
 assert.match(html,/Nao representa aprovacao de credito/);
 assert.doesNotMatch(html,/type="file"|name="owner|name="broker/);
 assert.match(html,/Verificar prazos/);
});
