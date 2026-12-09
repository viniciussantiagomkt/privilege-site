import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const A='33333333-3333-4333-8333-333333333333', B='44444444-4444-4444-8444-444444444444';
const G='22222222-2222-4222-8222-222222222222', Admin='11111111-1111-4111-8111-111111111111';
const sql = async file => (await readFile(file,'utf8')).replace(/\r\n/g,'\n');
test('visit outcomes: full historical functions, own portfolios, durable atomic followup, revisions and replay', async () => {
  const directory=await mkdtemp(join(tmpdir(),'crm-visit-outcomes-'));
  let db=new PGlite(directory);
  async function as(user, statement, params=[]) {
    await db.exec('begin; set local role authenticated');
    try {
      await db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
      const result=await db.query(statement,params); await db.exec('commit'); return result.rows;
    } catch(e) { await db.exec('rollback'); throw e; }
  }
  const rpc=async(user,name,params=[]) => (await as(user,`select public.${name}(${params.map((_,i)=>'$'+(i+1)).join(',')}) as value`,params))[0].value;
  const record=(user,id,revision,payload,request=randomUUID())=>rpc(user,'crm_visit_outcome_record',[id,revision,request,payload]);
  const rejects=(promise,code)=>assert.rejects(promise,e=>{assert.equal(e.code,code,e.message);return true;});
  const payload=(patch={})=>({client_id:1,property_id:1,outcome:'completed',result:'Visita realizada, cliente avaliou o imovel',reason:'Registro manual',scheduled_at:'2030-01-01T12:00:00Z',occurred_at:'2020-01-01T12:00:00Z',followup_due_at:'2090-01-01T12:00:00Z',followup_title:'Retorno combinado',...patch});
  const counts=async()=> (await db.query(`select (select count(*) from audit_logs)::int audit,(select count(*) from crm_visit_outcome_events)::int events,(select count(*) from tasks)::int tasks,(select count(*) from crm_visit_outcome_requests)::int requests`)).rows[0];
  try {
    await db.exec(await sql('tests/fixtures/crm-schema-20261019.sql'));
    await db.exec('create role service_role nologin');
    for(const name of (await readdir('supabase/migrations')).filter(n=>n>='20261019'&&n.endsWith('.sql')).sort()) await db.exec(await sql(join('supabase/migrations',name)));
    await db.exec("insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic visit test')");
    for(const [id,role] of [[A,'broker'],[B,'broker'],[G,'manager'],[Admin,'admin']]) {
      await db.query('insert into auth.users(id,email) values($1,$2)',[id,id+'@example.invalid']);
      await db.query('insert into user_roles(id,role) values($1,$2)',[id,role]);
      if(role==='broker') await db.query('insert into brokers(id,name,active) values($1,$2,true)',[id,id]);
    }
    for(const [id,owner] of [[1,A],[2,B]]) {
      await db.query(`insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id,workflow_status,publish_on_site,presentation_enabled)
        overriding system value values($1,'Synthetic property',$2,'Private','City','casas',100000,$3,$3,'publicado',false,true)`,[id,'visit-test-'+id,owner]);
      await db.query("insert into clients(id,name,phone,broker_id) values($1,'Synthetic client','83999990000',$2)",[id,owner]);
      await db.query("insert into visits(id,client_id,property_id,broker_id,scheduled_at) values($1,$1,$1,$2,'2030-01-01T12:00:00Z')",[id,owner]);
    }
    const policies=(await db.query('select * from pg_policies order by tablename,policyname')).rows;
    await db.exec(await sql('supabase/proposed/crm_visit_outcomes_v1.sql'));
    assert.deepEqual((await db.query("select * from pg_policies where tablename not like 'crm_visit_outcome%' order by tablename,policyname")).rows,policies);
    assert.equal((await rpc(A,'crm_visit_outcome_list')).length,1);
    assert.equal((await rpc(B,'crm_visit_outcome_list'))[0].id,2);
    for(const user of [B,G,Admin]) {
      await rejects(rpc(user,'crm_visit_outcome_detail',[1]),'42501');
      await rejects(record(user,1,0,payload()),'42501');
    }
    for(const user of [G,Admin]) await rejects(rpc(user,'crm_visit_outcome_list'),'42501');
    await db.exec('begin; set local role anon');
    try { await rejects(db.query('select crm_visit_outcome_list()'),'42501'); } finally { await db.exec('rollback'); }
    await db.query('update brokers set active=false where id=$1',[A]);
    await rejects(rpc(A,'crm_visit_outcome_list'),'42501');
    await db.query('update brokers set active=true where id=$1',[A]);
    let before=await counts();
    await rejects(record(A,1,0,payload({client_id:2})),'42501');
    await rejects(record(A,1,0,payload({property_id:2})),'42501');
    await rejects(record(A,1,0,{outcome:'completed'}),'22023');
    await rejects(record(A,1,0,payload({reason:''})),'22023');
    await rejects(record(A,1,0,payload({followup_title:null})),'22023');
    await rejects(record(A,1,0,payload({occurred_at:null})),'22023');
    await rejects(record(A,1,0,payload({followup_due_at:'2000-01-01Z'})),'22023');
    assert.deepEqual(await counts(),before);
    // Actual old Agenda update, with its original audit trigger still enabled.
    const returned=await as(A,"update visits set notes='Agenda existing CRUD' where id=1 returning id");
    assert.deepEqual(returned,[{id:1}]);
    assert.equal((await rpc(A,'crm_visit_outcome_detail',[1])).visit.outcome_revision,1);
    await rejects(record(A,1,0,payload()),'PT409');
    before=await counts();
    assert.deepEqual(await as(A,"update visits set notes='Agenda existing CRUD' where id=1 returning id"),[{id:1}]);
    assert.deepEqual(await counts(),before);
    const confirmation=payload({outcome:'confirmed',occurred_at:null,followup_due_at:null,followup_title:null});
    const confirmed=await record(A,1,1,confirmation);
    assert.equal(confirmed.revision,2);
    const reschedule=payload({outcome:'rescheduled',scheduled_at:'2030-01-02T12:00:00Z',occurred_at:null,followup_due_at:null,followup_title:null});
    await record(A,1,2,reschedule);
    before=await counts();
    assert.equal((await record(A,1,3,reschedule)).changed,false);
    assert.deepEqual({...await counts(),requests:before.requests},before);
    assert.equal((await rpc(A,'crm_visit_outcome_detail',[1])).events[0].before_data.scheduled_at,'2030-01-01T12:00:00+00:00');
    const completed=payload({scheduled_at:'2030-01-02T12:00:00Z'});
    // A task insert constraint fails AFTER visit update/history: all effects must roll back.
    await db.exec("alter table tasks add constraint synthetic_followup_failure check(title<>'Retorno combinado')");
    before=await counts();
    await rejects(record(A,1,3,completed),'23514');
    assert.deepEqual(await counts(),before);
    assert.equal((await rpc(A,'crm_visit_outcome_detail',[1])).visit.status,'remarcada');
    await db.exec('alter table tasks drop constraint synthetic_followup_failure');
    const request=randomUUID();
    const saved=await record(A,1,3,completed,request);
    assert.equal(saved.revision,4); assert.ok(saved.event_id); assert.ok(saved.task_id);
    before=await counts();
    assert.deepEqual(await record(A,1,3,completed,request),saved);
    assert.deepEqual(await counts(),before);
    await rejects(record(A,1,3,{...completed,reason:'Changed'},request),'PT409');
    const noop=await record(A,1,4,completed);
    assert.equal(noop.changed,false);
    assert.deepEqual({...await counts(),requests:before.requests},before);
    await rejects(record(A,1,3,completed),'PT409');
    await rejects(record(A,1,4,{...reschedule,scheduled_at:'2030-01-03T12:00:00Z'}),'PT409');
    await rejects(as(A,"update visits set outcome_payload='{}' where id=1"),'42501');
    await rejects(as(A,'delete from crm_visit_outcome_events'),'42501');
    await rejects(as(A,'update tasks set visit_outcome_event_id=null where id=$1',[saved.task_id]),'42501');
    await rejects(as(A,'delete from tasks where id=$1',[saved.task_id]),'42501');
    await rejects(as(B,"insert into tasks(title,broker_id,due_at,visit_outcome_event_id) values('Forged',$1,'2091-01-01Z',$2)",[B,saved.event_id]),'42501');
    await rejects(as(A,"insert into visits(client_id,property_id,broker_id,scheduled_at,outcome_payload) values(1,1,$1,'2031-01-01Z','{}')",[A]),'42501');
    // Legacy task edits remain supported, but cross-type reservations cannot collide.
    await as(A,"update tasks set status='concluida' where id=$1",[saved.task_id]);
    await as(A,"update tasks set status='pendente' where id=$1",[saved.task_id]);
    await rejects(as(A,"insert into visits(client_id,property_id,broker_id,scheduled_at) values(1,1,$1,'2090-01-01T12:00:59Z')",[A]),'PT409');
    await rejects(db.query('update crm_visit_outcome_events set revision=99 where id=$1',[saved.event_id]),'42501');
    await rejects(db.query('insert into tasks(title,broker_id,due_at,visit_outcome_event_id) values(\'Duplicate\',$1,now(),$2)',[A,saved.event_id]),'23505');
    await rejects(db.query('insert into tasks(title,broker_id,due_at,visit_outcome_event_id) values(\'Unknown\',$1,now(),999999)',[A]),'23503');
    const history=await rpc(A,'crm_visit_outcome_detail',[1]);
    assert.equal(history.events.length,4);
    assert.equal(history.events[0].followup.id,saved.task_id);
    assert.equal(history.events[0].after_data.outcome_payload.result,completed.result);
    assert.equal((await rpc(A,'crm_visit_outcome_detail',[1,3])).events.length,2);
    assert.equal((await rpc(A,'crm_visit_outcome_list',[1])).length,0);
    await db.close(); db=new PGlite(directory);
    assert.deepEqual(await record(A,1,3,completed,request),saved);
    assert.equal((await rpc(A,'crm_visit_outcome_detail',[1])).events[0].followup.id,saved.task_id);
    // Own absence/cancellation, task collision and missing known relations.
    const absent=payload({client_id:2,property_id:2,outcome:'absent',followup_due_at:null,followup_title:null});
    await record(B,2,0,absent);
    assert.equal((await rpc(B,'crm_visit_outcome_detail',[2])).visit.status,'cancelada');
    await db.query("insert into visits(id,broker_id,scheduled_at) values(3,$1,'2030-01-03Z')",[A]);
    await rejects(rpc(A,'crm_visit_outcome_detail',[3]),'42501');
    await db.query("insert into visits(id,client_id,property_id,broker_id,scheduled_at) values(4,1,1,$1,'2030-01-04Z')",[A]);
    before=await counts();
    await rejects(record(A,4,0,payload({scheduled_at:'2030-01-04Z'})),'PT409'); // Existing followup occupies the same minute.
    assert.deepEqual(await counts(),before);
    await record(A,4,0,payload({scheduled_at:'2030-01-04Z',outcome:'cancelled',occurred_at:null,followup_due_at:null,followup_title:null}));
    for(let i=0;i<52;i++) await as(A,'update visits set notes=$1 where id=4',['Legacy history '+i]);
    const page=await rpc(A,'crm_visit_outcome_detail',[4]);
    assert.equal(page.events.length,50);
    assert.equal((await rpc(A,'crm_visit_outcome_detail',[4,page.events.at(-1).revision])).events.length,3);
    await db.query("insert into visits(id,client_id,property_id,broker_id,scheduled_at) select 100+n,1,1,$1,'2050-01-01Z'::timestamptz+n*interval '1 day' from generate_series(1,51) n",[A]);
    const list=await rpc(A,'crm_visit_outcome_list'); assert.equal(list.length,50);
    assert.equal((await rpc(A,'crm_visit_outcome_list',[list.at(-1).id])).length,3);
    // Split creator/responsible assignments are legitimate; public visibility alone is not.
    for(const [index,owner,broker] of [[0,B,A],[1,A,B],[2,A,null],[3,B,B]]) {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)",[Admin]);
      await db.query('update properties set owner_id=$1,broker_id=$2 where id=1',[owner,broker]);
      await db.query("select set_config('request.jwt.claim.sub','',false)");
      const id=900+index;
      await db.query("insert into visits(id,client_id,property_id,broker_id,scheduled_at) values($1,1,1,$2,'2060-01-01Z'::timestamptz+$3*interval '1 day')",[id,A,index]);
      const valid=payload({scheduled_at:`2060-01-0${index+1}T00:00:00Z`,followup_due_at:null,followup_title:null});
      if(index<3) {
        assert.equal((await rpc(A,'crm_visit_outcome_detail',[id])).visit.id,id);
        assert.ok((await rpc(A,'crm_visit_outcome_list')).some(v=>v.id===id));
        assert.equal((await record(A,id,0,valid)).revision,1);
        for(const user of [B,G,Admin]) {
          await rejects(rpc(user,'crm_visit_outcome_detail',[id]),'42501');
          await rejects(record(user,id,0,valid),'42501');
        }
      } else {
        await rejects(rpc(A,'crm_visit_outcome_detail',[id]),'42501');
        await rejects(record(A,id,0,valid),'42501');
        assert.equal((await rpc(A,'crm_visit_outcome_list')).length,0);
      }
    }
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[Admin]);
    await db.query('update properties set owner_id=$1,broker_id=$1 where id=1',[A]);
    await db.query("select set_config('request.jwt.claim.sub','',false)");
    await db.exec('update properties set deleted_at=now() where id=1');
    await rejects(rpc(A,'crm_visit_outcome_detail',[1]),'42501');
    await rejects(record(A,1,3,completed,request),'42501');
    await db.exec('update properties set deleted_at=null where id=1');
    await db.query('update clients set broker_id=$1 where id=1',[B]);
    await rejects(rpc(A,'crm_visit_outcome_detail',[1]),'42501');
    await rejects(record(A,1,3,completed,request),'42501');
    assert.equal((await rpc(A,'crm_visit_outcome_list')).length,0);
  } finally { await db.close(); assert.ok(directory.startsWith(join(tmpdir(),'crm-visit-outcomes-'))); await rm(directory,{recursive:true,force:true}); }
});
