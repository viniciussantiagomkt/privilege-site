import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
const A='00000000-0000-4000-8000-000000000001', B='00000000-0000-4000-8000-000000000002';
async function setup() {
 const db=new PGlite();
 await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth; create schema crm_private;
 create table auth.users(id uuid primary key, banned_until timestamptz, deleted_at timestamptz); insert into auth.users(id) values('${A}'),('${B}');
 create table public.brokers(id uuid primary key, active boolean); insert into public.brokers values('${A}',true),('${B}',true);
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create function public.can_manage_commercial() returns boolean language sql stable as $$select auth.uid() is not null$$;
 create function public.can_manage_operations() returns boolean language sql stable as $$select auth.uid()='${A}'::uuid$$;
 create table public.clients(id bigint primary key,broker_id uuid,deleted_at timestamptz,name text,phone text);
 insert into clients values(1,'${A}',null,'Synthetic A','5511000000001'),(2,'${B}',null,'Synthetic B','5511000000002');
 create table public.user_roles(id uuid primary key, role text, disabled_at timestamptz);
 insert into user_roles values('${A}','admin',null),('${B}','broker',null);
 grant usage on schema public,auth,crm_private to authenticated,anon,service_role;`);
 await db.exec(fs.readFileSync('supabase/migrations/20261105172215_crm_quick_service.sql','utf8').split('create function public.crm_valid_client_interest')[0]+'commit;');
 await db.exec(fs.readFileSync('supabase/proposed/crm_whatsapp_delivery_v1.sql','utf8'));
 await db.query(`insert into crm_private.whatsapp_bindings values
 ($1,'own','individual','123',true,false,'{"appointment":{"pt_BR":1}}'),
 ($1,'office','institutional','456',true,true,'{"appointment":{"pt_BR":1}}'),
 ($2,'own','individual','789',true,false,'{"appointment":{"pt_BR":1}}')`,[A,B]);
 const as=async(id=A,role='authenticated')=>{ await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id||'']);await db.exec(`set role ${role}`); };
 const command=async(payload,key=randomUUID())=>(await db.query('select crm_whatsapp_command($1,$2::jsonb) r',[key,JSON.stringify(payload)])).rows[0].r;
 const consent=(extra={})=>command({action:'consent',client_id:1,alias:'own',granted:true,evidence:'Synthetic permission reference',...extra});
 const payload={action:'enqueue',client_id:1,alias:'own',template:'appointment',language:'pt_BR',params:['Synthetic']};
 const enqueue=(extra={},key=randomUUID())=>command({...payload,...extra},key);
 const claim=async()=>{await as(null,'service_role');return (await db.query('select crm_whatsapp_claim() r')).rows[0].r;};
 const result=(c,state,id=null)=>db.query('select crm_whatsapp_result($1,$2,$3,$4)',[c.id,c.lease,state,id]);
 await as(); return {db,as,command,consent,payload,enqueue,claim,result};
}
test('PGlite owner RLS, foreign 42501, no self-provision or public/service enqueue',async()=>{
 const {db,as,consent,enqueue,command}=await setup();try {
 await assert.rejects(()=>enqueue(),e=>e.code==='42501'); await consent(); await enqueue();
 await as(B); assert.equal((await db.query('select * from crm_whatsapp_outbox')).rows.length,0);assert.equal((await db.query('select * from crm_whatsapp_events')).rows.length,0);
 for(const payload of [{action:'enqueue',client_id:1,alias:'own',template:'appointment',language:'pt_BR',params:['x']},{action:'consent',client_id:1,alias:'own',granted:true,evidence:'fake'}]) await assert.rejects(()=>command(payload),e=>e.code==='42501');
 await assert.rejects(()=>db.exec(`update crm_private.whatsapp_bindings set approved=true`),e=>e.code==='42501');
 await assert.rejects(()=>db.exec(`select crm_whatsapp_claim()`),e=>e.code==='42501');
 await assert.rejects(()=>db.query('select crm_whatsapp_dispatch_allowed($1,$2)',[randomUUID(),randomUUID()]),e=>e.code==='42501');
 await assert.rejects(()=>db.query('select crm_private.whatsapp_actor_allowed($1,false)',[A]),e=>e.code==='42501');
 await as(null,'anon');await assert.rejects(()=>db.exec('select crm_whatsapp_read()'),e=>e.code==='42501');
 await as(null,'service_role');await assert.rejects(()=>command({action:'consent',client_id:1}),e=>e.code==='42501');
 await assert.rejects(()=>db.exec("update crm_whatsapp_outbox set state='sent'"),e=>e.code==='42501');
 await as();await assert.rejects(()=>db.exec("update crm_whatsapp_outbox set state='sent'"),e=>e.code==='42501');
 }finally{await db.close();}
});
test('PGlite explicit institutional grant never widens private client access',async()=>{
 const {db,as,consent,enqueue}=await setup();try {
 await consent({alias:'office'}); await enqueue({alias:'office'});
 await assert.rejects(()=>enqueue({client_id:2,alias:'office'}),e=>e.code==='42501');
 await as(null,'service_role');await assert.rejects(()=>db.exec(`insert into crm_private.whatsapp_bindings values('${B}','office','institutional','456',true,true,'{}')`),e=>e.code==='42501');
 await db.exec('reset role');await db.exec(`insert into crm_private.whatsapp_bindings values('${B}','office','institutional','456',true,true,'{}')`);
 await as(B);await assert.rejects(()=>consent({client_id:2,alias:'office'}),e=>e.code==='42501');
 assert.deepEqual((await db.query('select crm_whatsapp_read() r')).rows[0].r.senders.map(s=>s.alias),['own']);
 }finally{await db.close();}
});
test('PGlite receipt+event atomic dedup, conflict, template allowlist and consent phone binding',async()=>{
 const {db,as,consent,enqueue,payload,command}=await setup();try {
 await consent(); const key=randomUUID();const first=await enqueue({},key);assert.deepEqual(await enqueue({},key),first);
 await assert.rejects(()=>enqueue({params:['other']},key),e=>e.code==='PT409');
 for(const extra of [{template:'arbitrary'},{language:'en_US'},{params:[]},{params:[{}]},{to:'15555550199'},{url:'https://bad.invalid'},{params:null}]) await assert.rejects(()=>enqueue(extra),e=>e.code==='22023');
 assert.equal((await db.query('select * from crm_whatsapp_events')).rows.length,1);
 await db.exec('reset role');assert.equal((await db.query('select * from crm_private.whatsapp_requests')).rows.length,2);
 await db.exec("update clients set phone='5511000000003' where id=1");await as(); await assert.rejects(()=>enqueue(),e=>e.code==='42501');
 await consent();await enqueue();await consent({granted:false});await assert.rejects(()=>enqueue(),e=>e.code==='42501');
 // Failed commands leave no receipt: a corrected payload can use the same key.
 const retry=randomUUID();await assert.rejects(()=>command(payload,retry));await consent();await command(payload,retry);
 }finally{await db.close();}
});
test('PGlite exclusive lease, atomic terminal receipt, idempotent result and no terminal retry',async()=>{
 const {db,consent,enqueue,claim,result}=await setup();try {
 await consent();await enqueue();const c=await claim();assert.ok(c.lease);assert.equal(c.to,'5511000000001');assert.equal(await claim(),null);
 await assert.rejects(()=>result({...c,lease:randomUUID()},'sent','wamid.fixture'),e=>e.code==='42501');
 await assert.rejects(()=>result(c,'delivered','wamid.fixture'),e=>e.code==='22023');
 await result(c,'sent','wamid.fixture');await result(c,'sent','wamid.fixture');await assert.rejects(()=>result(c,'failed'),e=>e.code==='PT409');assert.equal(await claim(),null);
 await db.exec('reset role');assert.deepEqual((await db.query('select state from crm_whatsapp_events order by id')).rows.map(r=>r.state),['pending','processing','sent']);
 }finally{await db.close();}
});
test('PGlite expired lease becomes unknown, never reclaimed; stale result cannot overwrite',async()=>{
 const {db,consent,enqueue,claim,result}=await setup();try {
 await consent();await enqueue();const c=await claim();await db.exec('reset role');await db.exec("update crm_whatsapp_outbox set lease_until=now()-interval '1 second'");
 assert.equal(await claim(),null);await assert.rejects(()=>result(c,'sent','wamid.late'),e=>e.code==='PT409');
 await db.exec('reset role');assert.equal((await db.query('select state from crm_whatsapp_outbox')).rows[0].state,'unknown');
 }finally{await db.close();}
});
test('PGlite revoked consent or transferred client blocks queued send at claim',async()=>{
 const {db,as,consent,enqueue,claim}=await setup();try {
 await consent();await enqueue();await consent({granted:false});assert.equal(await claim(),null);
 await as();await consent();await enqueue();await db.exec('reset role');await db.query('update clients set broker_id=$1 where id=1',[B]);assert.equal(await claim(),null);
 await db.exec('reset role');assert.ok((await db.query('select state from crm_whatsapp_outbox')).rows.every(r=>r.state==='failed'));
 }finally{await db.close();}
});
test('PGlite event failure rolls back outbox+receipt; same request succeeds after correction',async()=>{
 const {db,as,consent,enqueue}=await setup();try {
 await consent();await db.exec('reset role');await db.exec(`create function crm_private.reject_test_event() returns trigger language plpgsql as $$begin raise exception 'synthetic event failure';end$$;
 create trigger reject_test before insert on crm_whatsapp_events for each row execute function crm_private.reject_test_event();`);
 await as();const key=randomUUID();await assert.rejects(()=>enqueue({},key));
 await db.exec('reset role');assert.equal((await db.query('select count(*)::int n from crm_whatsapp_outbox')).rows[0].n,0);
 assert.equal((await db.query('select count(*)::int n from crm_private.whatsapp_requests')).rows[0].n,1);
 await db.exec('drop trigger reject_test on crm_whatsapp_events');await as();await enqueue({},key);
 assert.equal((await db.query('select count(*)::int n from crm_whatsapp_events')).rows[0].n,1);
 }finally{await db.close();}
});
test('PGlite account rebinding invalidates saved consent and old queued message',async()=>{
 const {db,as,consent,enqueue,claim}=await setup();try {
 await consent();await enqueue();await db.exec('reset role');await db.exec("update crm_private.whatsapp_bindings set phone_id='999' where alias='own'");
 await as();await assert.rejects(()=>enqueue(),e=>e.code==='42501');assert.equal(await claim(),null);
 await as();await consent();await enqueue();const c=await claim();assert.equal(c.phone_id,'999');
 }finally{await db.close();}
});
test('PGlite role disabled after enqueue blocks worker and late lease result is unknown',async()=>{
 const {db,as,consent,enqueue,claim,result}=await setup();try {
 await consent();await enqueue();await db.exec('reset role');await db.exec("update user_roles set disabled_at=now() where role='admin'");assert.equal(await claim(),null);
 await db.exec('reset role');await db.exec('update user_roles set disabled_at=null');await as();await enqueue();const c=await claim();
 await db.exec('reset role');await db.exec("update crm_whatsapp_outbox set lease_until=now()-interval '1 second' where state='processing'");await as(null,'service_role');await result(c,'sent','wamid.late');
 await db.exec('reset role');assert.deepEqual((await db.query("select state,provider_id from crm_whatsapp_outbox where id=$1",[c.id])).rows[0],{state:'unknown',provider_id:null});
 }finally{await db.close();}
});
const path=fileURLToPath(new URL('../lib/server/whatsapp-delivery.ts',import.meta.url));
const m=new Module(path);m.paths=Module._nodeModulePaths(process.cwd());m._compile(ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,path);
const api=m.exports;
const env={WHATSAPP_API_ENABLED:'true',WHATSAPP_OUTBOUND_ENABLED:'true',WHATSAPP_DEPLOYMENT:'production',NODE_ENV:'production',WHATSAPP_GRAPH_VERSION:'v99.0',WHATSAPP_WORKER_BEARER:'synthetic-worker-secret-not-real-123456',WHATSAPP_SENDERS_JSON:JSON.stringify([{actor:A,alias:'own',phoneId:'123',token:'synthetic-token-not-a-real-credential'}])};
const item={id:randomUUID(),lease:randomUUID(),owner_id:A,alias:'own',phone_id:'123',to:'15555550101',template:'appointment',language:'pt_BR',params:['Synthetic']};

const revocations={
 banned:`update auth.users set banned_until=now()+interval '1 day' where id='${A}'`,
 disabled:`update user_roles set disabled_at=now() where id='${A}'`,
 inactive:`update brokers set active=false where id='${A}'`,
 deleted:`update auth.users set deleted_at=now() where id='${A}'`,
 roleChanged:`update user_roles set role='visitor' where id='${A}'`,
 missingBroker:`delete from brokers where id='${A}'`,
};
for(const [reason,mutation] of Object.entries(revocations)) {
 for(const boundary of ['claim','dispatch']) test(`queued then ${reason}: ${boundary} denies service worker without session or provider send`,async()=>{
  const h=await setup();try {
   await h.db.exec('reset role');await h.db.exec(`update user_roles set role='broker' where id='${A}'`);
   await h.as();await h.consent();await h.enqueue();
   let sends=0;
   if(boundary==='claim') {
    await h.db.exec('reset role');await h.db.exec(mutation);
    assert.equal(await h.claim(),null);
   } else {
    const c=await h.claim();assert.ok(c);
    await h.db.exec('reset role');await h.db.exec(mutation);await h.as(null,'service_role');
    const db={rpc:async(name,args)=>{
     if(name==='crm_whatsapp_claim')return {data:c};
     if(name==='crm_whatsapp_dispatch_allowed')return {data:(await h.db.query('select crm_whatsapp_dispatch_allowed($1,$2) r',[args.p_id,args.p_lease])).rows[0].r};
     assert.equal(name,'crm_whatsapp_result');await h.result(c,args.p_state,args.p_provider_id);return {error:null};
    }};
    const response=await api.dispatchWorker(new Request('http://local',{headers:{Authorization:`Bearer ${env.WHATSAPP_WORKER_BEARER}`}}),env,db,async()=>{sends++;throw Error('forbidden');});
    assert.equal((await response.json()).state,'failed');
   }
   assert.equal(sends,0);assert.equal(await h.claim(),null);
   await h.db.exec('reset role');assert.equal((await h.db.query('select state from crm_whatsapp_outbox')).rows[0].state,'failed');
  }finally{await h.db.close();}
 });
}
test('active broker with expired ban passes real service claim and dispatch revalidation',async()=>{
 const h=await setup();try {
  await h.db.exec('reset role');await h.db.exec(`update user_roles set role='broker' where id='${A}'; update auth.users set banned_until=now()-interval '1 second'`);
  await h.as();await h.consent();await h.enqueue();let sends=0;
  const db={rpc:async(name,args)=>{
   if(name==='crm_whatsapp_claim')return {data:await h.claim()};
   if(name==='crm_whatsapp_dispatch_allowed')return {data:(await h.db.query('select crm_whatsapp_dispatch_allowed($1,$2) r',[args.p_id,args.p_lease])).rows[0].r};
   await h.result({id:args.p_id,lease:args.p_lease},args.p_state,args.p_provider_id);return {error:null};
  }};
  const response=await api.dispatchWorker(new Request('http://local',{headers:{Authorization:`Bearer ${env.WHATSAPP_WORKER_BEARER}`}}),env,db,async()=>{sends++;return Response.json({messaging_product:'whatsapp',messages:[{id:'wamid.valid'}]});});
  assert.equal((await response.json()).state,'sent');assert.equal(sends,1);assert.equal(await h.claim(),null);
 }finally{await h.db.close();}
});
test('provider boundary: disabled default, preview/staging deny, actor and registered endpoint binding',async()=>{
 let calls=0;const noFetch=async()=>{calls++;throw Error('forbidden');};
 for(const e of [{},{...env,WHATSAPP_API_ENABLED:'false'},{...env,WHATSAPP_OUTBOUND_ENABLED:'false'},{...env,VERCEL_ENV:'preview'},{...env,WHATSAPP_DEPLOYMENT:'staging'},{...env,WHATSAPP_GRAPH_VERSION:'https://bad.invalid'}]) assert.equal((await api.deliver(item,e,noFetch)).state,'failed');
 for(const change of [{owner_id:B},{alias:'office'},{phone_id:'999'},{to:'https://bad.invalid'}]) assert.equal((await api.deliver({...item,...change},env,noFetch)).state,'failed');
 assert.equal(calls,0);
});
test('mock HTTP: fixed Graph host, credentials only headers, acceptance is sent not delivered',async()=>{
 let count=0;const fetcher=async(url,init)=>{
 count++;assert.equal(url,'https://graph.facebook.com/v99.0/123/messages');assert.equal(init.redirect,'error');
 const body=JSON.parse(init.body);assert.equal(body.to,item.to);assert.equal(body.type,'template');assert.equal(body.template.language.code,'pt_BR');assert.ok(!init.body.includes('synthetic-token'));
 return Response.json({messaging_product:'whatsapp',messages:[{id:'wamid.synthetic'}]});};
 assert.deepEqual(await api.deliver(item,env,fetcher),{state:'sent',providerId:'wamid.synthetic'});assert.equal(count,1);
 for(const status of [400,401,403,429]) assert.equal((await api.deliver(item,env,async()=>new Response('',{status}))).state,'failed');
 for(const fetcher of [async()=>{throw Error('timeout secret');},async()=>new Response('',{status:500}),async()=>new Response('',{status:408}),async()=>Response.json({messages:[]}),async()=>new Response('invalid json')]) assert.deepEqual(await api.deliver(item,env,fetcher),{state:'unknown',providerId:null});
});
test('worker strict bearer, independent activation, claim/result and unsaved-result truth',async()=>{
 let claims=0,sends=0,results=0;const req=(token=env.WHATSAPP_WORKER_BEARER)=>new Request('http://local/api',{method:'POST',headers:{Authorization:`Bearer ${token}`}});
 const db={rpc:async(name,args)=>{if(name==='crm_whatsapp_claim'){claims++;return {data:item};} if(name==='crm_whatsapp_dispatch_allowed')return {data:true}; results++;assert.equal(args.p_state,'unknown');return {error:null};}};
 const fetcher=async()=>{sends++;throw Error('ambiguous');};
 assert.equal((await api.dispatchWorker(req('wrong'),env,db,fetcher)).status,401);
 assert.equal((await api.dispatchWorker(req(),{...env,WHATSAPP_OUTBOUND_ENABLED:'false'},db,fetcher)).status,503);assert.equal(claims,0);
 const r=await api.dispatchWorker(req(),env,db,fetcher);assert.equal((await r.json()).state,'unknown');assert.equal(sends,1);assert.equal(results,1);
 const failedDb={rpc:async(name)=>name==='crm_whatsapp_claim'?{data:item}:name==='crm_whatsapp_dispatch_allowed'?{data:true}:{error:{code:'offline'}}};
 const unconfirmed=await api.dispatchWorker(req(),env,failedDb,fetcher);assert.equal(unconfirmed.status,503);assert.equal((await unconfirmed.json()).review_required,true);
 const before=sends;let writes=0;
 const unavailable={rpc:async(name)=>{if(name==='crm_whatsapp_claim')return {data:item};if(name==='crm_whatsapp_dispatch_allowed')return {error:{code:'offline'}};writes++;throw Error('unexpected result write');}};
 assert.equal((await api.dispatchWorker(req(),env,unavailable,fetcher)).status,503);assert.equal(sends,before);assert.equal(writes,0);
 const disabled=await api.whatsappHandler(new Request('http://local'),{});assert.equal(disabled.status,503);assert.equal((await disabled.json()).pending_count,null);
});
test('API mocked auth/database: scoped GET, configuration mismatch, explicit POST, no credential response',async()=>{
 let actor=A,authError=false,readError=null;const calls=[];
 let bindings=[{alias:'own',phone_id:'123',scope:'individual',templates:{appointment:{pt_BR:1}}}];
 const fake={auth:{getUser:async()=>authError?{error:{},data:{user:null}}:{data:{user:{id:actor}}}},rpc:async(name,args)=>{
 calls.push({name,args});if(name==='crm_whatsapp_read')return readError?{error:readError}:{data:{items:[],clients:[{id:1,name:'Synthetic'}],pending_count:3,senders:bindings}};
 return {data:{id:item.id,state:'pending'}};
 }};
 const mocked=new Module(path);mocked.paths=m.paths;mocked.require=name=>name==='@supabase/supabase-js'?{createClient:()=>fake}:Module.prototype.require.call(mocked,name);
 mocked._compile(ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,path);
 const handle=mocked.exports.whatsappHandler;
 const e={...env,NEXT_PUBLIC_SUPABASE_URL:'https://synthetic.invalid',NEXT_PUBLIC_SUPABASE_ANON_KEY:'synthetic-public-key',SUPABASE_SERVICE_ROLE_KEY:'synthetic-service-secret'};
 const req=(body,headers={Authorization:'Bearer synthetic-user-session'})=>new Request('http://local/api',{method:body?'POST':'GET',headers, ...(body?{body:JSON.stringify(body)}:{})});
 assert.equal((await handle(req(null,{}),e)).status,401);authError=true;assert.equal((await handle(req(),e)).status,401);authError=false;
 const snapshot=await (await handle(req(),e)).json();assert.equal(snapshot.pending_count,3);assert.equal(snapshot.connected,true);assert.equal(snapshot.blocked,false);
 assert.ok(!JSON.stringify(snapshot).includes('synthetic-service-secret'));assert.ok(!JSON.stringify(snapshot).includes('phone_id'));assert.equal(calls.filter(c=>c.name==='crm_whatsapp_command').length,0);
 actor=B;const other=await (await handle(req(),e)).json();assert.equal(other.connected,false);assert.equal(other.blocked,true);assert.deepEqual(other.senders,[]);actor=A;
 const body={request_id:randomUUID(),payload:{action:'enqueue',client_id:1,alias:'own',template:'appointment',language:'pt_BR',params:['Synthetic']}};
 assert.equal((await handle(req(body),e)).status,200);assert.deepEqual(calls.at(-1).args.p_payload,body.payload);
 bindings=[{...bindings[0],phone_id:'999'}];assert.equal((await handle(req(body),e)).status,403);assert.equal((await (await handle(req(),e)).json()).connected,false);
 readError={code:'42501'};assert.equal((await handle(req(),e)).status,403);
 assert.equal((await handle(req(body,{'x-whatsapp-worker':'true',Authorization:'Bearer synthetic-user-session'}),e)).status,401);
});
function uiHarness({seed=null,failFirst=false,readFailure=false,throwRead=false}={}) {
 const snapshot={pending_count:2,clients:[{id:1,name:'Synthetic'}],senders:[{alias:'own',scope:'individual',phone_id:'not-for-display',templates:{appointment:{pt_BR:1}}}],items:['pending','sent','failed','unknown'].map((state,i)=>({id:String(i),client_id:1,alias:'own',template:'appointment',state}))};
 const states=[seed,'',false,'1','own','appointment:pt_BR',['Synthetic'],'Synthetic evidence',true];
 const calls=[],effects=[],networkCalls=[],ref={current:null};let index=0,posts=0,rendered=false;
 const loaded={exports:{}};
 const code=ts.transpileModule(fs.readFileSync(new URL('../components/crm/WhatsAppOutbox.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(code,{module:loaded,exports:loaded.exports,crypto:globalThis.crypto,fetch:async(...args)=>{
 networkCalls.push(args);throw Error('No Graph, Next API, service or other direct HTTP calls permitted');
 },require:name=>{
 if(name==='react/jsx-runtime')return jsx;
 if(name==='react')return {useState:()=>{const i=index++;return [states[i],v=>{states[i]=typeof v==='function'?v(states[i]):v;}];},useRef:()=>ref,useCallback:fn=>fn,useEffect:fn=>{if(!rendered)effects.push(fn);}};
 if(name==='@/lib/supabase')return {supabase:{rpc:async(name,args)=>{
 calls.push({name,args});
 if(name==='crm_whatsapp_read') {
 if(throwRead)throw Error('RPC transport unavailable');
 return readFailure?{data:null,error:{code:'42501',message:'private backend error'}}:{data:snapshot,error:null};
 }
 assert.equal(name,'crm_whatsapp_command');
 if(++posts===1 && failFirst)return {data:null,error:{code:'unconfirmed'}};
 return {data:args.p_payload.action==='consent'?{consent_saved:true}:{state:'pending',id:randomUUID()},error:null};
 }}};
 if(name==='lucide-react')return {ListPlus:()=>null,RefreshCw:()=>null,ShieldCheck:()=>null};throw Error(name);
 }});
 const render=()=>{index=0;const root=loaded.exports.WhatsAppOutbox();rendered=true;return root;};
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 function find(node,predicate){if(!node||typeof node!=='object')return null;if(Array.isArray(node)){for(const c of node){const r=find(c,predicate);if(r)return r;}return null;}return predicate(node)?node:find(node.props?.children,predicate);}
 return {snapshot,calls,networkCalls,effects,render,flush,find,setReadFailure:value=>{readFailure=value;}};
}
test('UI mount reads only narrow owner RPC without Graph/Next API/service; external state stays unverified',async()=>{
 const h=uiHarness();h.render();for(const effect of h.effects)effect();await h.flush();
 const root=h.render(),text=JSON.stringify(root);assert.deepEqual(h.calls.map(c=>c.name),['crm_whatsapp_read']);assert.equal(h.networkCalls.length,0);
 assert.match(text,/Envio externo nao verificado \/ bloqueado/);assert.match(text,/Pendentes: 2/);for(const label of ['Pendente','Aceita pelo provedor (entrega nao confirmada)','Falhou','Resultado desconhecido: revisao manual']) assert.ok(text.includes(label));
 assert.ok(!text.includes('wa.me'));assert.ok(!text.includes('Enviar agora'));assert.ok(!text.includes('Entregue'));assert.ok(!text.includes('not-for-display'));
 // Even incidental connection flags from an adapter cannot imply external readiness.
 h.snapshot.connected=true;h.snapshot.outboundConfigured=true;
 h.find(root,n=>n.props['aria-label']==='Atualizar fila').props.onClick();await h.flush();assert.match(JSON.stringify(h.render()),/Envio externo nao verificado \/ bloqueado/);assert.equal(h.networkCalls.length,0);
});
test('UI explicit enqueue keeps same request after ambiguous backend response; never sends recipient phone',async()=>{
 const h=uiHarness({failFirst:true});h.render();for(const effect of h.effects)effect();await h.flush();
 let root=h.render();h.find(root,n=>n.type==='button' && JSON.stringify(n.props.children).includes('Adicionar a fila')).props.onClick();await h.flush();
 root=h.render();assert.ok(JSON.stringify(root).includes('Operacao nao confirmada pelo backend'));
 h.find(root,n=>n.type==='button' && JSON.stringify(n.props.children).includes('Adicionar a fila')).props.onClick();await h.flush();
 const commands=h.calls.filter(c=>c.name==='crm_whatsapp_command').map(c=>c.args);assert.equal(commands.length,2);assert.equal(commands[0].p_request,commands[1].p_request);
 assert.equal(commands[0].p_payload.client_id,1);assert.equal(commands[0].p_payload.action,'enqueue');assert.ok(!('to' in commands[0].p_payload));assert.ok(!('phone' in commands[0].p_payload));assert.equal(h.networkCalls.length,0);
});
test('UI RPC failure or missing count is unavailable, never fake zero or stale queue success',async()=>{
 for(const config of [{readFailure:true},{throwRead:true}]) {
 const h=uiHarness(config);h.render();for(const effect of h.effects)effect();await h.flush();const text=JSON.stringify(h.render());
 assert.match(text,/Contagem indisponivel/);assert.ok(!text.includes('Pendentes: 0'));assert.ok(!text.includes('private backend error'));assert.equal(h.networkCalls.length,0);
 }
 const h=uiHarness();h.render();for(const effect of h.effects)effect();await h.flush();h.setReadFailure(true);
 h.find(h.render(),n=>n.props['aria-label']==='Atualizar fila').props.onClick();await h.flush();
 let text=JSON.stringify(h.render());assert.match(text,/Contagem indisponivel/);assert.ok(!text.includes('Pendentes: 2'));
 h.setReadFailure(false);h.snapshot.pending_count=null;
 h.find(h.render(),n=>n.props['aria-label']==='Atualizar fila').props.onClick();await h.flush();text=JSON.stringify(h.render());assert.match(text,/Contagem indisponivel/);assert.ok(!text.includes('Pendentes: 0'));
 h.snapshot.pending_count=0;h.find(h.render(),n=>n.props['aria-label']==='Atualizar fila').props.onClick();await h.flush();assert.match(JSON.stringify(h.render()),/Pendentes: 0/);
});
test('UI consent save is a separate explicit authenticated RPC command, never implicit send',async()=>{
 const h=uiHarness();h.render();for(const effect of h.effects)effect();await h.flush();
 const root=h.render();h.find(root,n=>n.type==='button' && JSON.stringify(n.props.children).includes('Salvar consentimento')).props.onClick();await h.flush();
 const commands=h.calls.filter(c=>c.name==='crm_whatsapp_command');assert.equal(commands.length,1);assert.equal(commands[0].args.p_payload.action,'consent');assert.equal(commands[0].args.p_payload.granted,true);assert.equal(h.networkCalls.length,0);
 assert.deepEqual(h.calls.map(c=>c.name),['crm_whatsapp_read','crm_whatsapp_command','crm_whatsapp_read']);
});
