import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import ts from 'typescript';

const require=Module.createRequire(import.meta.url);
function compile(file,deps={}) {
  const m=new Module(file);
  m.require=name=>Object.hasOwn(deps,name)?deps[name]:require(name);
  m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);
  return m.exports;
}
function find(node,predicate) {
  if(!node||typeof node!=='object') return null;
  if(predicate(node)) return node;
  for(const child of [node.props?.children].flat(Infinity)) {const value=find(child,predicate);if(value)return value;}
  return null;
}
test('outcome RPC contract preserves full payload, expected revision and request ID; failures never fabricate success',async()=>{
  let call; let response={data:{changed:true,task_id:9},error:null};
  const api=compile('lib/crm/visit-outcomes.ts',{'@/lib/supabase':{supabase:{rpc:async(name,args)=>{call={name,args};return response;}}}});
  const payload={client_id:1,property_id:2,outcome:'completed',result:'Manual',reason:'Manual',scheduled_at:'2030-01-01Z',occurred_at:'2020-01-01Z',followup_due_at:null,followup_title:null};
  await api.recordVisitOutcome(3,7,'synthetic-request',payload);
  assert.deepEqual(call,{name:'crm_visit_outcome_record',args:{p_id:3,p_expected_revision:7,p_request_id:'synthetic-request',p_payload:payload}});
  for(const [code,pattern] of [['PT409',/Atualize/],['42501',/carteira/],['PGRST202',/instalada/],['42883',/instalada/],['42P01',/instalada/],['22023',/Invalid payload/]]) {
    response={data:null,error:{code,message:'Invalid payload'}};
    await assert.rejects(api.visitOutcomeRpc('crm_visit_outcome_list'),pattern);
  }
  response={data:null,error:null}; await assert.rejects(api.visitOutcomeRpc('crm_visit_outcome_list'),/indisponivel/);
});

test('no-props session boundary discards account/role data; complete form submits the selected persisted visit',async()=>{
  const visit={id:8,client_id:1,property_id:2,scheduled_at:'2030-01-01T12:00:00Z',outcome_revision:4,status:'confirmada'};
  const ctx={userId:'a',role:'broker',loading:false,errors:{}};
  const calls=[];
  let index=0; const refs=[];
  const states=[[visit],{visit,events:[]},'completed',true,false,false,'','',false,false];
  const react={useCallback:fn=>fn,useEffect(){},useState:()=>[states[index++],()=>{}],useRef:value=>{const ref={current:value};refs.push(ref);return ref;}};
  const api={recordVisitOutcome:async(...args)=>{calls.push(args);return {changed:true};},visitOutcomeRpc:async()=>({visit,events:[]})};
  const {VisitOutcomes}=compile('components/crm/VisitOutcomes.tsx',{react,'./Workspace':{useWorkspace:()=>ctx},'@/lib/crm/visit-outcomes':api});
  assert.equal(VisitOutcomes.length,0);
  const boundary=VisitOutcomes(); assert.match(boundary.key,/a:broker/);
  ctx.userId='b'; assert.notEqual(VisitOutcomes().key,boundary.key);
  ctx.role='manager'; assert.notEqual(VisitOutcomes().key,boundary.key);
  ctx.errors.session='Denied'; assert.equal(VisitOutcomes().props.unavailable,true);
  const tree=boundary.type(boundary.props);
  const form=find(tree,n=>n.type==='form'); assert.ok(form);
  const original=globalThis.FormData;
  const values={result:'Cliente interessado',reason:'Relato presencial',occurred_at:'2020-01-01T12:00',followup_due_at:'2090-01-01T12:00',followup_title:'Retornar ao cliente'};
  globalThis.FormData=class{get(key){return values[key]??null;}};
  try {
    let prevented=false; await form.props.onSubmit({preventDefault(){prevented=true;},currentTarget:{}});
    assert.ok(prevented); assert.equal(calls.length,1);
    const [id,revision,request,payload]=calls[0];
    assert.equal(id,8); assert.equal(revision,4); assert.match(request,/^[0-9a-f-]{36}$/);
    assert.deepEqual(Object.keys(payload).sort(),['client_id','followup_due_at','followup_title','occurred_at','outcome','property_id','reason','result','scheduled_at']);
    assert.equal(payload.client_id,1); assert.equal(payload.property_id,2); assert.equal(payload.scheduled_at,visit.scheduled_at);
    assert.equal(payload.followup_title,values.followup_title); assert.ok(payload.followup_due_at.endsWith('Z'));
  } finally {globalThis.FormData=original;}
});
