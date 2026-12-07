import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
const source=readFileSync('lib/server/meta-lead-ingress.ts','utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022}}).outputText;
const {metaLeadIngress}=await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
const env={META_LEAD_INGRESS_ENABLED:'true',META_LEAD_EXTERNAL_APPROVED:'true',VERCEL_ENV:'production',META_APP_SECRET:'s'.repeat(32),META_WEBHOOK_VERIFY_TOKEN:'v'.repeat(32),META_GRAPH_VERSION:'v25.0',META_LEAD_BINDINGS_JSON:JSON.stringify([{page:'1',form:'2',token:'mock-token'}]),SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock-service'};
const payload=JSON.stringify({object:'page',entry:[{id:'1',changes:[{field:'leadgen',value:{page_id:'1',form_id:'2',leadgen_id:'3'}}]}]});
const request=(raw=payload,signed=true)=>new Request('https://local.invalid/api/integrations/meta/leads',{method:'POST',body:raw,headers:{'x-hub-signature-256':`sha256=${signed?createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex'):'0'.repeat(64)}`}});
test('HTTP boundary: disabled/preview, verification, HMAC before parse, bounds and official provider mock',async()=>{
 let calls=0;
 const mock=async(url,init)=>{calls++;assert.equal(init.redirect,'error');assert.ok(!url.includes('mock-token'));if(calls===1){assert.equal(new URL(url).host,'graph.facebook.com');assert.equal(init.headers.Authorization,'Bearer mock-token');return Response.json({id:'3',form_id:'2',field_data:[{name:'full_name',values:['Synthetic Contact']},{name:'phone_number',values:['83999990000']}]});}assert.ok(url.endsWith('/rpc/crm_ingest_meta_lead'));return Response.json({replayed:false});};
 assert.equal((await metaLeadIngress(request(),{},mock)).status,503);
 assert.equal((await metaLeadIngress(request(),{...env,VERCEL_ENV:'preview'},mock)).status,503);
 assert.equal((await metaLeadIngress(request('{',false),env,mock)).status,401);
 assert.equal(calls,0);
 assert.equal((await metaLeadIngress(request('{'),env,mock)).status,400);
 assert.equal((await metaLeadIngress(request('x'.repeat(65537)),env,mock)).status,413);
 assert.equal((await metaLeadIngress(request(payload.replace('"form_id":"2"','"form_id":"9"')),env,mock)).status,400);
 const get=new Request(`https://local.invalid/?hub.mode=subscribe&hub.verify_token=${env.META_WEBHOOK_VERIFY_TOKEN}&hub.challenge=123`);
 assert.equal(await (await metaLeadIngress(get,env,mock)).text(),'123');
 assert.equal((await metaLeadIngress(request(),env,mock)).status,200);assert.equal(calls,2);
 const fail=await metaLeadIngress(request(),env,async()=>Response.json({error:{message:'TOKEN PRIVATE'}},{status:401}));
 assert.equal(fail.status,503);assert.ok(!(await fail.text()).includes('TOKEN'));
});

test('Actual PGlite RPC, legitimate SQL actors only (not real HTTP/Auth)',async()=>{
 const db=new PGlite();const sql=p=>readFileSync(p,'utf8').replace(/\r\n/g,'\n');
 const a='11111111-1111-4111-8111-111111111111', b='33333333-3333-4333-8333-333333333333';
 try {
 await db.exec(sql('tests/fixtures/crm-schema-20261019.sql'));
 for(const f of readdirSync('supabase/migrations').filter(f=>f.startsWith('20261019')||f==='20261028143926_crm_marketing_delivery_notifications.sql'||f.endsWith('_crm_optional_lead_reasons.sql')||f==='20261029184222_crm_campaign_attribution.sql').sort())await db.exec(sql('supabase/migrations/'+f));
 const normalizer=sql('supabase/migrations/20261105172215_crm_quick_service.sql');
 await db.exec(normalizer.slice(normalizer.indexOf('create function public.crm_normalize_client_phone'),normalizer.indexOf('create function public.crm_valid_client_interest')));
 await db.exec("do $$begin if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role;end if;end $$;");
 await db.exec(sql('supabase/proposed/crm_meta_lead_ingress_v1.sql'));
 await db.exec("insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic organization')");
 for(const [id,role] of [[a,'admin'],[b,'broker']]){await db.query('insert into auth.users(id,email) values($1,$2)',[id,role+'@example.invalid']);await db.query('insert into user_roles(id,role) values($1,$2)',[id,role]);}
 await db.query("insert into brokers(id,name) values($1,'Synthetic broker')",[b]);
 const actor=async(role,uid,query,params=[])=>{await db.exec('begin;set local role '+role);try{await db.query("select set_config('request.jwt.claim.sub',$1,true)",[uid||'']);const result=await db.query(query,params);await db.exec('commit');return result.rows;}catch(e){await db.exec('rollback');throw e;}};
 const campaign=(await actor('authenticated',a,'select crm_save_campaign(null,$1::jsonb) id',[JSON.stringify({name:'Synthetic Meta',scope:'company',platform:'meta',objective:'leads',entry_channel:'native_form',status:'active',routing:'broker',destination_broker_id:b})]))[0].id;
 await actor('authenticated',a,"select crm_bind_meta_leads('1','2',$1,'configured_owner',true,true)",[campaign]);
 const ingest=(event='3',phone='83999990000')=>actor('service_role',null,"select crm_ingest_meta_lead('1','2',$1,'Synthetic Contact',$2) result",[event,phone]);
 await assert.rejects(actor('authenticated',b,"select crm_ingest_meta_lead('1','2','3','Synthetic Contact','83999990000')"));
 assert.equal((await ingest())[0].result.replayed,false);
 assert.equal((await ingest())[0].result.replayed,true);
 for(const table of ['leads','crm_lead_attributions','lead_assignments','tasks','notifications'])assert.equal((await db.query(`select count(*)::int n from ${table}`)).rows[0].n,1,table);
 await assert.rejects(ingest('4')); // same canonical phone, no merge or duplicate
 assert.equal((await db.query('select count(*)::int n from crm_private.meta_lead_receipts')).rows[0].n,1);
 await db.query('update user_roles set disabled_at=now() where id=$1',[a]);
 await assert.rejects(ingest('5','83988880000'));
 await db.query('update user_roles set disabled_at=null where id=$1',[a]);
 await db.query('update brokers set active=false where id=$1',[b]);
 await assert.rejects(ingest('5','83988880000'));
 assert.equal((await actor('authenticated',a,'select * from leads')).length,0,'management cannot read assigned portfolio');
 await db.query('update brokers set active=true where id=$1',[b]);
 const personal=(await actor('authenticated',b,'select crm_save_campaign(null,$1::jsonb) id',[JSON.stringify({name:'Synthetic personal',scope:'personal',platform:'meta',objective:'leads',entry_channel:'native_form',status:'active',routing:'broker'})]))[0].id;
 await actor('authenticated',b,"select crm_bind_meta_leads('1','9',$1,'configured_owner',false,true)",[personal]);
 await assert.rejects(actor('authenticated',a,"select crm_bind_meta_leads('1','9',$1,'configured_owner',false,true)",[personal]));
 await actor('service_role',null,"select crm_ingest_meta_lead('1','9','8','Private Synthetic','83999990000')");
 assert.equal((await actor('authenticated',a,'select * from leads')).length,0);
 assert.equal((await actor('authenticated',b,'select * from leads')).length,2,'equal phone does not merge company/personal scopes');
 await assert.rejects(actor('service_role',null,"select crm_ingest_meta_lead('1','9','3','Private Synthetic','83999990000')"),'provider ID global collision');
 const queue=(await actor('authenticated',a,'select crm_save_campaign(null,$1::jsonb) id',[JSON.stringify({name:'Synthetic queue',scope:'company',platform:'meta',objective:'leads',entry_channel:'native_form',status:'active',routing:'institutional'})]))[0].id;
 await actor('authenticated',a,"select crm_bind_meta_leads('1','10',$1,'institutional_unassigned',false,true)",[queue]);
 await actor('service_role',null,"select crm_ingest_meta_lead('1','10','10','Queue Synthetic','83977770000')");
 assert.equal((await actor('authenticated',a,'select * from leads')).length,1);
 assert.equal((await db.query('select count(*)::int n from tasks')).rows[0].n,1,'no implicit follow-up');
 await db.query("update crm_campaigns set status='paused' where id=$1",[queue]);
 await assert.rejects(actor('service_role',null,"select crm_ingest_meta_lead('1','10','11','Queue Synthetic','83966660000')"));
 } finally {await db.close();}
});
