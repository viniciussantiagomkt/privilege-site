import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';

const read = path => readFileSync(path,'utf8').replace(/\r\n/g,'\n');
const transpile = path => ts.transpileModule(read(path),{compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022}}).outputText;
const moduleUrl = js => `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`;
const helper = await import(moduleUrl(transpile('lib/server/campaign-landing.ts').replace('"@/lib/crm/quick-service"',JSON.stringify(moduleUrl(transpile('lib/crm/quick-service.ts'))))));
const { captureCampaignLanding, loadCampaignLanding, createLandingCapability, landingTokenHash } = helper;
const env={CAMPAIGN_LANDING_ENABLED:'true',CAMPAIGN_LANDING_EXTERNAL_APPROVED:'true',VERCEL_ENV:'production',CAMPAIGN_LANDING_ORIGIN:'https://landing.example.invalid',CAMPAIGN_TURNSTILE_SITE_KEY:'mock-site-key',CAMPAIGN_TURNSTILE_SECRET_KEY:'mock-secret',SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_ANON_KEY:'mock-anon',SUPABASE_SERVICE_ROLE_KEY:'mock-service'};
const token='a'.repeat(64), action=randomUUID();
const data=(extra={})=>({token,action_id:action,name:'Synthetic Contact',phone:'(83) 99999-0000',consent:true,turnstile:'mock-proof',attribution:{utm_source:'campaign'},...extra});
const request=(value=data(),headers={})=>new Request(env.CAMPAIGN_LANDING_ORIGIN+'/api/integrations/campaigns/capture',{method:'POST',headers:{'content-type':'application/json',origin:env.CAMPAIGN_LANDING_ORIGIN,'sec-fetch-site':'same-origin',...headers},body:typeof value==='string'?value:JSON.stringify(value)});
const proof=(p=data(),extra={})=>({success:true,hostname:'landing.example.invalid',action:'campaign_capture',cdata:`${landingTokenHash(p.token).slice(0,32)}_${p.action_id}`,challenge_ts:new Date().toISOString(),...extra});

test('Landing HTTP: default-off and preview isolation; origin, bounds, consent, UTM and Turnstile before service write',async()=>{
 let writes=0, verifies=0, reads=0;
 const mock=async(url,init)=>{
  assert.equal(init.redirect,'error');assert.ok(!url.includes('mock-secret'));assert.equal(init.cache,'no-store');
  if(url.endsWith('/crm_read_campaign_landing')){reads++;assert.equal(init.headers.apikey,'mock-anon');assert.equal(JSON.parse(init.body).capability_hash,landingTokenHash(token));return Response.json({title:'Imóveis',subject:'general',owner_id:'must-not-escape'});}
  if(url==='https://challenges.cloudflare.com/turnstile/v0/siteverify'){verifies++;assert.equal(init.body.get('secret'),'mock-secret');assert.equal(init.body.get('response'),'mock-proof');return Response.json(proof());}
  assert.ok(url.endsWith('/crm_capture_landing_lead'));writes++;assert.equal(init.headers.apikey,'mock-service');
  const args=JSON.parse(init.body);assert.equal(args.contact_phone,'5583999990000');assert.ok(!Object.hasOwn(args,'token'));assert.equal(args.proof_hash,landingTokenHash('mock-proof'));
  return Response.json({replayed:false,lead_id:1234});
 };
 assert.equal((await captureCampaignLanding(request(),{},mock)).status,503);
 assert.equal((await captureCampaignLanding(request(),{...env,VERCEL_ENV:'preview',META_LEAD_PREVIEW_APPROVED:'true'},mock)).status,503);
 assert.equal((await loadCampaignLanding(token,{},mock)).status,'disabled');assert.equal(reads,0);
 for(const h of [{origin:'https://attacker.invalid'},{'sec-fetch-site':'cross-site'},{origin:''},{'sec-fetch-site':''}])assert.equal((await captureCampaignLanding(request(data(),h),env,mock)).status,403);
 assert.equal((await captureCampaignLanding(request(data(),{'content-type':'text/plain'}),env,mock)).status,415);
 assert.equal((await captureCampaignLanding(request('x'.repeat(8193)),env,mock)).status,400);
 assert.equal((await captureCampaignLanding(request(data(),{'content-length':'9000'}),env,mock)).status,413);
 for(const bad of [{consent:false},{consent:'true'},{name:'x'},{phone:'+1 2125550123'},{token:'short'},{turnstile:'x'.repeat(2049)},{attribution:{owner_id:'forged'}},{attribution:{utm_source:'line\nbreak'}},{campaign_id:99}])assert.equal((await captureCampaignLanding(request(data(bad)),env,mock)).status,400);
 assert.equal(reads,0);assert.equal(verifies,0);assert.equal(writes,0);
 const view=await loadCampaignLanding(token,env,mock);assert.deepEqual(view.metadata,{title:'Imóveis',subject:'general'});
 assert.equal((await captureCampaignLanding(request(),env,mock)).status,200);assert.equal(writes,1);
 for(const bad of [{success:false},{hostname:'evil.invalid'},{action:'another_action'},{cdata:'other-binding'},{challenge_ts:'invalid'},{challenge_ts:new Date(Date.now()-301000).toISOString()}]){
  const rejected=await captureCampaignLanding(request(),env,async(url,init)=>url.includes('siteverify')?Response.json(proof(data(),bad)):mock(url,init));
  assert.equal(rejected.status,403);
 }
 assert.equal(writes,1);
 const failure=await captureCampaignLanding(request(),env,async()=>{throw Error('secret upstream error');});
 assert.equal(failure.status,503);assert.ok(!(await failure.text()).includes('secret'));
});

test('Capability issuance sends only hash to owner RPC and never invents a persisted binding',async()=>{
 let args;
 const issued=await createLandingCapability(async(name,value)=>{assert.equal(name,'crm_create_landing_binding');args=value;return {data:randomUUID(),error:null};},{campaignId:12,expiresAt:new Date(Date.now()+86400000).toISOString(),mode:'configured_owner',followUp:false});
 assert.match(issued.token,/^[a-f0-9]{64}$/);assert.equal(args.capability_hash,landingTokenHash(issued.token));assert.ok(!JSON.stringify(args).includes(issued.token));
 assert.equal(issued.path,'/captacao/'+issued.token);
 await assert.rejects(createLandingCapability(async()=>({data:null,error:{message:'denied'}}),{campaignId:12,expiresAt:'invalid',mode:'configured_owner',followUp:false}));
});

test('Actual PGlite RPCs + mocked official Turnstile HTTP boundary; legitimate SQL actors, not real Auth/HTTP',async()=>{
 const db=new PGlite();
 const ids={admin:'11111111-1111-4111-8111-111111111111',manager:'22222222-2222-4222-8222-222222222222',a:'33333333-3333-4333-8333-333333333333',b:'44444444-4444-4444-8444-444444444444'};
 const actor=async(role,uid,query,params=[])=>{
  await db.exec('begin;set local role '+role);
  try{await db.query("select set_config('request.jwt.claim.sub',$1,true)",[uid||'']);const r=await db.query(query,params);await db.exec('commit');return r.rows;}catch(e){await db.exec('rollback');throw e;}
 };
 const owned=(who,query,params=[])=>actor('authenticated',ids[who],query,params);
 const service=(query,params=[])=>actor('service_role',null,query,params);
 const anon=(query,params=[])=>actor('anon',null,query,params);
 const save=(who,extra={})=>owned(who,'select crm_save_campaign(null,$1::jsonb) id',[JSON.stringify({name:'Private internal campaign name',scope:'company',platform:'organic',objective:'leads',entry_channel:'site',status:'active',routing:'broker',destination_broker_id:ids.a,...extra})]).then(r=>r[0].id);
 const issue=async(who,campaign,mode='configured_owner',followUp=false)=>createLandingCapability(async(_name,args)=>{
  const rows=await owned(who,'select crm_create_landing_binding($1,$2,$3,$4,$5) id',[args.target_campaign,args.capability_hash,args.expires_at,args.distribution_mode,args.follow_up]);return {data:rows[0].id,error:null};
 },{campaignId:campaign,expiresAt:new Date(Date.now()+86400000).toISOString(),mode,followUp});
 const capture=(cap,event=randomUUID(),phone='83999990000',extra={})=>service('select crm_capture_landing_lead($1,$2,$3,$4,$5::jsonb,$6,$7) result',[
  landingTokenHash(cap.token),event,extra.name||'Synthetic Contact',phone,JSON.stringify(extra.attribution||{utm_source:'fixture'}),extra.consent??true,extra.proof||landingTokenHash(randomUUID())]);
 try{
  await db.exec(read('tests/fixtures/crm-schema-20261019.sql'));
  await db.exec('create role service_role;');
  for(const f of readdirSync('supabase/migrations').filter(f=>f>='20261019'&&f.endsWith('.sql')).sort())await db.exec(read('supabase/migrations/'+f));
  await db.exec(read('supabase/proposed/crm_visit_outcomes_v1.sql'));
  await db.exec(read('supabase/proposed/crm_meta_lead_ingress_v1.sql'));
  await db.exec("insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic organization')");
  for(const [who,id] of Object.entries(ids)){
   await db.query('insert into auth.users(id,email) values($1,$2)',[id,who+'@example.invalid']);await db.query('insert into user_roles(id,role) values($1,$2)',[id,['admin','manager'].includes(who)?who:'broker']);
   if(['a','b'].includes(who))await db.query('insert into brokers(id,name) values($1,$2)',[id,'Synthetic '+who]);
  }
  const meta=await save('admin',{platform:'meta',entry_channel:'native_form'});
  await db.query("insert into crm_private.meta_lead_approvals(page_id,form_id,owner_id,campaign_id,enabled) values('1','2',$1,$2,true)",[ids.admin,meta]);
  await owned('admin',"select crm_bind_meta_leads('1','2',$1,'configured_owner',true,true)",[meta]);
  await service("select crm_ingest_meta_lead('1','2','3','Meta Synthetic','83988880000')");
  await db.exec(read('supabase/proposed/crm_landing_capture_v1.sql'));
  assert.equal((await service("select crm_ingest_meta_lead('1','2','3','Meta Synthetic','83988880000') result"))[0].result.replayed,true,'old Meta receipt survives extraction');
  await service("select crm_ingest_meta_lead('1','2','4','Meta Synthetic','83988880001')");
  await db.exec("update crm_private.meta_lead_approvals set enabled=false");
  await assert.rejects(service("select crm_ingest_meta_lead('1','2','5','Meta Synthetic','83988880002')"),{code:'42501'});
  await db.exec("update crm_private.meta_lead_approvals set enabled=true");
  const general=await save('admin');const cap=await issue('admin',general,'configured_owner',true);
  const metadata=(await anon('select crm_read_campaign_landing($1) metadata',[landingTokenHash(cap.token)]))[0].metadata;
  assert.deepEqual(metadata,{subject:'general',title:'Imóveis'});
  const stored=(await db.query('select * from crm_private.landing_capture_bindings')).rows;
  assert.ok(!JSON.stringify(stored).includes(cap.token));assert.equal(stored[0].token_hash,landingTokenHash(cap.token));
  for(const who of ['manager','a','b']){await assert.rejects(issue(who,general));assert.equal((await owned(who,'select crm_list_landing_bindings($1) result',[general]))[0].result.length,0);}
  const listing=(await owned('admin','select crm_list_landing_bindings($1) result',[general]))[0].result;assert.equal(listing.length,1);assert.ok(!JSON.stringify(listing).includes(landingTokenHash(cap.token)));
  for(const role of ['anon','authenticated']){
   await assert.rejects(actor(role,role==='authenticated'?ids.a:null,"select crm_capture_landing_lead($1,$2,'Synthetic','83999990000','{}',true,$3)",[landingTokenHash(cap.token),randomUUID(),'b'.repeat(64)]));
   await assert.rejects(actor(role,null,'select * from crm_private.landing_capture_bindings'));
  }
  await assert.rejects(service("select crm_private.capture_trusted_campaign_lead('landing_form',$1,$2,'Synthetic','83999990000','{}',true,$3)",[landingTokenHash(cap.token),randomUUID(),'b'.repeat(64)]));
  const event=randomUUID(), oneProof=landingTokenHash('one-proof');
  assert.equal((await capture(cap,event,'83999990000',{proof:oneProof}))[0].result.replayed,false);
  assert.equal((await capture(cap,event,'83999990000'))[0].result.replayed,true);
  await assert.rejects(capture(cap,event,'83999990001'));
  await assert.rejects(capture(cap,randomUUID(),'83999990001',{proof:oneProof}),'proof reuse fails even if provider converges slowly');
  await assert.rejects(capture(cap,randomUUID(),'+55 (83) 99999-0000'));
  await assert.rejects(capture(cap,randomUUID(),'83999990002',{consent:false}));
  await assert.rejects(capture(cap,randomUUID(),'83999990002',{attribution:{broker_id:ids.b}}));
  assert.equal((await db.query('select count(*)::int n from crm_private.landing_capture_receipts')).rows[0].n,1,'failed writes roll back receipts');
  for(const table of ['lead_assignments','tasks','notifications'])assert.equal((await db.query(`select count(*)::int n from ${table}`)).rows[0].n,3,'two Meta + one landing: '+table);
  assert.equal((await db.query("select bool_and(not reserves_schedule) ok from tasks")).rows[0].ok,true);
  await db.exec("update tasks set due_at='2090-01-01T12:00:00Z'");
  await db.query("insert into tasks(title,broker_id,due_at) values('Exclusive appointment',$1,'2090-01-01T12:00:00Z')",[ids.a]);
  await assert.rejects(db.query("insert into tasks(title,broker_id,due_at) values('Conflicting appointment',$1,'2090-01-01T12:00:00Z')",[ids.a]),{code:'PT409'});
  await db.exec("delete from tasks where title='Exclusive appointment'");
  const att=(await db.query("select * from crm_lead_attributions where provenance='landing_form'")).rows[0];assert.equal(att.routing_result,'assigned');assert.equal(att.details.utm_source,'fixture');
  for(const who of ['admin','manager','b'])assert.equal((await owned(who,'select * from leads')).length,0,'no overshare '+who);
  await db.query('update user_roles set disabled_at=now() where id=$1',[ids.admin]);await assert.rejects(capture(cap,randomUUID(),'83999990002'));
  assert.equal((await anon('select crm_read_campaign_landing($1) result',[landingTokenHash(cap.token)]))[0].result,null);
  await db.query('update user_roles set disabled_at=null where id=$1',[ids.admin]);
  await db.query('update brokers set active=false where id=$1',[ids.a]);await assert.rejects(capture(cap,randomUUID(),'83999990002'));
  await db.query('update brokers set active=true where id=$1',[ids.a]);
  // Development: generic public metadata, no private development name/conditions.
  const dev=(await db.query("insert into developments(name,sales_conditions) values('Confidential development','Private conditions') returning id")).rows[0].id;
  const development=await save('admin',{development_id:dev,routing:'institutional',destination_broker_id:null});
  const devCap=await issue('admin',development,'institutional_unassigned');
  assert.deepEqual((await anon('select crm_read_campaign_landing($1) result',[landingTokenHash(devCap.token)]))[0].result,{title:'Empreendimentos',subject:'development'});
  await assert.rejects(capture(devCap,event,'83999990000'),'global action cannot move bindings');
  await capture(devCap,randomUUID(),'83999990003');
  assert.equal((await owned('manager','select * from leads')).length,1,'only unassigned company queue visible');
  assert.equal((await db.query('select count(*)::int n from tasks')).rows[0].n,3,'no unassigned follow-up');
  // Property: actual published title only, private/unpublished property never exposed.
  const property=(await db.query("insert into properties(title,slug,description,location,category,price,owner_id,broker_id,workflow_status,publish_on_site,available_for_campaigns) values('Public house','synthetic-house','Public','City','casas','100000',$1,$1,'publicado',true,true) returning id",[ids.b])).rows[0].id;
  const personal=await save('b',{scope:'personal',property_id:property,routing:'broker',destination_broker_id:ids.b});const propCap=await issue('b',personal);
  assert.deepEqual((await anon('select crm_read_campaign_landing($1) result',[landingTokenHash(propCap.token)]))[0].result,{title:'Public house',subject:'property'});
  await capture(propCap,randomUUID(),'83999990000');assert.equal((await owned('b','select * from leads')).length,1,'same phone in another private portfolio remains separate');
  await db.query('update properties set publish_on_site=false where id=$1',[property]);
  assert.equal((await anon('select crm_read_campaign_landing($1) result',[landingTokenHash(propCap.token)]))[0].result,null);await assert.rejects(capture(propCap));await assert.rejects(issue('b',personal));
  // Full application HTTP -> mocked Turnstile -> actual service RPC, no external request.
  const httpData=data({token:cap.token,action_id:randomUUID(),phone:'83999990004',turnstile:'new-proof'});
  const boundary=async(url,init)=>{
   if(url==='https://challenges.cloudflare.com/turnstile/v0/siteverify')return Response.json(proof(httpData));
   const args=JSON.parse(init.body);
   if(url.endsWith('/crm_read_campaign_landing'))return Response.json((await anon('select crm_read_campaign_landing($1) result',[args.capability_hash]))[0].result);
   assert.ok(url.endsWith('/crm_capture_landing_lead'));
   return Response.json((await service('select crm_capture_landing_lead($1,$2,$3,$4,$5::jsonb,$6,$7) result',[args.capability_hash,args.action_id,args.contact_name,args.contact_phone,JSON.stringify(args.attribution),args.consent,args.proof_hash]))[0].result);
  };
  assert.equal((await captureCampaignLanding(request(httpData),env,boundary)).status,200);
  assert.equal((await captureCampaignLanding(request(httpData),env,boundary)).status,200,'repeated action returns generic acceptance');
  // Force a downstream failure after receipt/lead/attribution insertion: everything rolls back.
  const beforeFailure=(await db.query('select count(*)::int n from leads')).rows[0].n;
  await db.exec("create function public.test_landing_task_failure() returns trigger language plpgsql as $$begin raise exception 'Synthetic downstream failure';end $$;create trigger test_landing_task_failure before insert on tasks for each row execute function public.test_landing_task_failure();");
  await assert.rejects(capture(cap,randomUUID(),'83999990006'));
  assert.equal((await db.query('select count(*)::int n from leads')).rows[0].n,beforeFailure);
  await db.exec('drop trigger test_landing_task_failure on tasks;drop function public.test_landing_task_failure();');
  await db.query("update crm_campaigns set entry_channel='native_form' where id=$1",[general]);await assert.rejects(capture(cap));
  await db.query("update crm_campaigns set entry_channel='site',status='paused' where id=$1",[general]);await assert.rejects(capture(cap));
  await db.query("update crm_campaigns set status='active',destination_broker_id=$2 where id=$1",[general,ids.b]);await assert.rejects(capture(cap));
  await db.query('update crm_campaigns set destination_broker_id=$2 where id=$1',[general,ids.a]);
  await owned('admin','select crm_revoke_landing_binding($1)',[cap.bindingId]);await assert.rejects(capture(cap));
  assert.equal((await captureCampaignLanding(request(httpData),env,boundary)).status,404);
  await db.query("update crm_private.landing_capture_bindings set expires_at=now()-interval '1 second',created_at=now()-interval '1 day' where id=$1",[devCap.bindingId]);await assert.rejects(capture(devCap));
  await assert.rejects(service("select crm_ingest_meta_lead($1,'2','9','Synthetic','83999990005')",[landingTokenHash(cap.token)]),'landing hashes cannot become Meta page IDs');
  await assert.rejects(service("select crm_capture_landing_lead('1:2',$1,'Synthetic','83999990005','{}',true,$2)",[randomUUID(),'b'.repeat(64)]),'Meta IDs cannot become landing capabilities');
 } finally {await db.close();}
});
