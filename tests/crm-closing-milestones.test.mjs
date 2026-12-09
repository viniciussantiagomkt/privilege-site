import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
const A='00000000-0000-4000-8000-000000000001', B='00000000-0000-4000-8000-000000000002';
const due='2026-12-20T12:00:00Z';
async function setup() {
 const db=new PGlite();
 await db.exec(`create role anon; create role authenticated; create schema auth; create schema crm_private;
 create table auth.users(id uuid primary key); insert into auth.users values('${A}'),('${B}');
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create function public.can_manage_commercial() returns boolean language sql stable as $$select auth.uid() is not null$$;
 create table clients(id bigint primary key,broker_id uuid,deleted_at timestamptz);
 create table properties(id bigint primary key,broker_id uuid,owner_id uuid,deleted_at timestamptz);
 create table proposals(id bigint primary key,broker_id uuid,client_id bigint references clients,property_id bigint references properties);
 insert into clients values(1,'${A}',null),(2,'${B}',null);
 insert into properties values(1,'${A}','${A}',null),(2,'${B}','${B}',null);
 insert into proposals values(1,'${A}',1,1),(2,'${B}',2,2);
 create table notifications(user_id uuid,title text,description text,type text,entity_type text,entity_id bigint,target_path text,event_key text);
 create unique index on notifications(user_id,event_key) where event_key is not null;
 grant usage on schema auth,crm_private to authenticated,anon;`);
 for(const file of ['crm_closing_cases_v1.sql','crm_closing_milestones_v1.sql']) await db.exec(fs.readFileSync(`supabase/proposed/${file}`,'utf8'));
 const as=async(id,role='authenticated')=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id??'']);await db.exec(`set role ${role}`);};
 await as(A);
 const base=async(payload,key=randomUUID())=>(await db.query('select crm_closing_command($1,$2::jsonb) r',[key,JSON.stringify(payload)])).rows[0].r;
 const c=await base({action:'create',proposal_id:1,kind:'financiamento',due_at:due});
 const command=async(payload,key=randomUUID())=>(await db.query('select crm_closing_milestones_command($1,$2::jsonb) r',[key,JSON.stringify(payload)])).rows[0].r;
 const read=async()=>(await db.query('select crm_closing_milestones_read($1) r',[c.case_id])).rows[0].r;
 const init={action:'initialize',case_id:c.case_id,revision:0};
 const update=(stage,revision,extra={})=>({action:'update',case_id:c.case_id,revision,stage,status:'concluido',due_at:due,external_role:'nenhum',reference:'PROTO-123',decision:'nao_informada',...extra});
 return {db,as,base,c,command,read,init,update};
}
test('PGlite persistent ordered milestones, manual external decision, history, replay, CAS',async()=>{
 const {db,command,read,init,update}=await setup();
 try {
 const id=randomUUID(); await command(init,id); assert.equal((await command(init,id)).revision,1);
 assert.equal((await read()).milestones.length,6);
 await assert.rejects(()=>command({...init,revision:1},id),e=>e.code==='PT409');
 await assert.rejects(()=>command(update('registro_contrato',1)),e=>e.code==='22023');
 const results=await Promise.allSettled([command(update('simulacao',1)),command(update('simulacao',1))]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(results.find(r=>r.status==='rejected').reason.code,'PT409');
 await assert.rejects(()=>command(update('analise_credito',2)),e=>e.code==='22023');
 await command(update('analise_credito',2,{decision:'aprovada_externamente',external_role:'banco'}));
 let rev=3;
 for(const s of ['itbi','cartorio','registro_contrato','entrega']) await command(update(s,rev++));
 const d=await read(); assert.equal(d.revision,7); assert.equal(d.history.length,7);
 assert.ok(d.milestones.every(m=>m.status==='concluido'&&m.responsible_id===A));
 assert.equal(d.history[0].snapshot.milestones[0].status,'pendente');
 await assert.rejects(()=>command(update('simulacao',7,{status:'bloqueado'})),e=>e.code==='22023');
 assert.equal((await read()).case.phase,'coleta');
 } finally {await db.close();}
});

test('PGlite generic completion guard: RPC rollback/retry, direct PATCH-equivalent and legacy cases',async()=>{
 const {db,as,base,c,command,read,init,update}=await setup();
 try {
 await command(init);
 await base({action:'add_item',case_id:c.case_id,revision:1,label:'imovel',due_at:due});
 const item=(await db.query('select * from crm_closing_items where case_id=$1',[c.case_id])).rows[0];
 await base({action:'mark_item',case_id:c.case_id,revision:2,item_id:item.id,item_revision:1,status:'conferido',due_at:due});
 await base({action:'phase',case_id:c.case_id,revision:3,phase:'analise'});
 await base({action:'phase',case_id:c.case_id,revision:4,phase:'aprovado'});
 const payload={action:'phase',case_id:c.case_id,revision:5,phase:'concluido'}, key=randomUUID();
 const snapshot=async()=>{
  await db.exec('reset role');
  const result=(await db.query(`select
   (select to_jsonb(c) from crm_closing_cases c where id=$1) as c,
   (select count(*)::int from crm_closing_history where case_id=$1) as history,
   (select count(*)::int from crm_closing_requests) as requests,
   (select count(*)::int from notifications) as notifications`,[c.case_id])).rows[0];
  await as(A); return result;
 };
 const before=await snapshot();
 await assert.rejects(()=>base(payload,key),e=>e.code==='22023');
 assert.deepEqual(await snapshot(),before);
 // A privileged SQL UPDATE models the write performed by a valid PATCH after ACL/RLS.
 // It must hit the trigger even though authenticated direct UPDATE stays forbidden.
 await db.exec('reset role');
 await assert.rejects(()=>db.query("update crm_closing_cases set phase='concluido' where id=$1 returning id",[c.case_id]),e=>e.code==='22023');
 await as(A); assert.deepEqual(await snapshot(),before);
 let rev=1;
 for(const stage of ['simulacao','analise_credito','itbi','cartorio','registro_contrato','entrega']) {
  await command(update(stage,rev++,stage==='analise_credito'?{decision:'aprovada_externamente'}:{}));
 }
 const result=await base(payload,key); assert.equal(result.revision,6);
 const completed=await snapshot();
 assert.deepEqual(await base(payload,key),result); assert.deepEqual(await snapshot(),completed);
 assert.equal((await read()).case.phase,'concluido');
 const legacy=await base({action:'create',proposal_id:1,kind:'documentacao',due_at:due});
 await base({action:'add_item',case_id:legacy.case_id,revision:1,label:'imovel',due_at:due});
 const legacyItem=(await db.query('select * from crm_closing_items where case_id=$1',[legacy.case_id])).rows[0];
 await base({action:'mark_item',case_id:legacy.case_id,revision:2,item_id:legacyItem.id,item_revision:1,status:'conferido',due_at:due});
 await base({action:'phase',case_id:legacy.case_id,revision:3,phase:'analise'});
 await base({action:'phase',case_id:legacy.case_id,revision:4,phase:'aprovado'});
 await assert.rejects(()=>base({action:'phase',case_id:legacy.case_id,revision:5,phase:'concluido'}),e=>e.code==='22023');
 await command({...init,case_id:legacy.case_id});
 let documentRevision=1;
 for(const stage of ['itbi','cartorio','registro_contrato','entrega'])
  await command({...update(stage,documentRevision++),case_id:legacy.case_id});
 assert.equal((await base({action:'phase',case_id:legacy.case_id,revision:5,phase:'concluido'})).revision,6);
 await db.exec('reset role');
 assert.equal((await db.query("update crm_closing_cases set phase='concluido' where id=$1 returning phase",[legacy.case_id])).rows[0].phase,'concluido');
 assert.equal((await db.query("select has_table_privilege('authenticated','crm_closing_cases','UPDATE') allowed")).rows[0].allowed,false);
 assert.equal((await db.query("select has_function_privilege('authenticated','crm_private.closing_milestones_completion_guard()','EXECUTE') allowed")).rows[0].allowed,false);
 } finally {await db.close();}
});

test('PGlite completion rejects uninitialized, missing and entirely deleted expected stages for both kinds',async()=>{
 const {db,as,base,command,init}=await setup();
 try {
  for(const kind of ['financiamento','documentacao']) {
   const c=await base({action:'create',proposal_id:1,kind,due_at:due});
   const close=()=>db.query("update crm_closing_cases set phase='concluido' where id=$1",[c.case_id]);
   await db.exec('reset role');
   await assert.rejects(close,e=>e.code==='22023');
   await as(A); await command({...init,case_id:c.case_id});
   await db.exec('reset role');
   await db.query("update crm_closing_milestones set status='concluido' where case_id=$1",[c.case_id]);
   await db.exec('begin');
   await db.query("delete from crm_closing_milestones where case_id=$1 and stage='itbi'",[c.case_id]);
   await assert.rejects(close,e=>e.code==='22023');
   await db.exec('rollback');
   await db.exec('begin');
   await db.query('delete from crm_closing_milestones where case_id=$1',[c.case_id]);
   await assert.rejects(close,e=>e.code==='22023');
   await db.exec('rollback');
   assert.equal((await close()).affectedRows,1);
   await as(A);
  }
 } finally {await db.close();}
});

test('PGlite explicit null required fields reject and roll back, including credit decision/reference',async()=>{
 const {db,command,read,init,update}=await setup();
 try {
 for(const field of ['action','case_id','revision']) await assert.rejects(()=>command({...init,[field]:null}),e=>e.code==='22023');
 assert.equal((await read()).revision,0);
 await command(init);
 const payload=update('simulacao',1);
 for(const field of ['action','case_id','revision','stage','status','due_at','external_role','reference','decision']) {
  await assert.rejects(()=>command({...payload,[field]:null}),e=>e.code==='22023');
  assert.equal((await read()).revision,1);
 }
 await command(payload);
 const credit=update('analise_credito',2,{decision:'aprovada_externamente'});
 for(const field of ['decision','reference']) await assert.rejects(()=>command({...credit,[field]:null}),e=>e.code==='22023');
 assert.equal((await read()).milestones[1].status,'pendente');
 const key=randomUUID(); await assert.rejects(()=>command({...credit,reference:null},key),e=>e.code==='22023');
 const result=await command(credit,key); assert.deepEqual(await command(credit,key),result);
 assert.equal((await read()).history.length,3);
 } finally {await db.close();}
});
test('PGlite foreign valid payloads 42501, RLS, anon, current links, immutable history',async()=>{
 const {db,as,command,read,init,update}=await setup();
 try {
 await command(init);
 await as(B);
 await assert.rejects(read,e=>e.code==='42501');
 await assert.rejects(()=>command(update('simulacao',1)),e=>e.code==='42501');
 assert.equal((await db.query('select * from crm_closing_milestones')).rows.length,0);
 await as(null,'anon'); await assert.rejects(read,e=>e.code==='42501');
 await assert.rejects(()=>command(init),e=>e.code==='42501');
 await as(A);
 await assert.rejects(()=>db.exec("update crm_closing_milestones set status='concluido'"),e=>e.code==='42501');
 await db.exec('reset role');
 await assert.rejects(()=>db.exec("update crm_closing_milestone_history set revision=90"),e=>e.code==='42501');
 await db.exec('update proposals set client_id=2 where id=1'); await as(A);
 await assert.rejects(read,e=>e.code==='42501');
 await assert.rejects(()=>command(update('simulacao',1)),e=>e.code==='42501');
 } finally {await db.close();}
});
test('PGlite rollback, unchanged 40001, blocked cases, document stages and deadlines',async()=>{
 const {db,as,base,c,command,read,init,update}=await setup();
 try {
 await command(init);
 await assert.rejects(()=>command(update('simulacao',1,{due_at:'infinity'})),e=>e.code==='23514');
 await assert.rejects(()=>command({...update('simulacao',1),responsible_id:B}),e=>e.code==='22023');
 assert.equal((await read()).revision,1);
 await base({action:'phase',case_id:c.case_id,revision:1,phase:'pendencia'});
 await assert.rejects(()=>command(update('simulacao',1)),e=>e.code==='22023');
 await assert.rejects(()=>command(update('analise_credito',1,{status:'bloqueado',decision:'aprovada_externamente'})),e=>e.code==='22023');
 await db.exec('reset role');
 await db.exec(`create function crm_private.inject_failure() returns trigger language plpgsql as $$begin raise serialization_failure; end$$;
 create trigger inject_failure before insert on crm_closing_milestone_history for each row execute function crm_private.inject_failure();`);
 await as(A);
 await assert.rejects(()=>command(update('simulacao',1,{status:'em_andamento'})),e=>e.code==='40001');
 assert.equal((await read()).milestones[0].status,'pendente');
 assert.equal((await read()).history.length,1);
 await db.exec('reset role'); await db.exec('drop trigger inject_failure on crm_closing_milestone_history'); await as(A);
 const d=await base({action:'create',proposal_id:1,kind:'documentacao',due_at:due});
 await command({...init,case_id:d.case_id});
 const rows=(await db.query('select stage from crm_closing_milestones where case_id=$1 order by position',[d.case_id])).rows;
 assert.deepEqual(rows.map(x=>x.stage),['itbi','cartorio','registro_contrato','entrega']);
 } finally {await db.close();}
});
