import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const A='00000000-0000-4000-8000-000000000001', B='00000000-0000-4000-8000-000000000002';
const M='00000000-0000-4000-8000-000000000003', D='00000000-0000-4000-8000-000000000004';
const due='2026-12-20T12:00:00Z';
async function setup() {
 const db=new PGlite();
 await db.exec(`create role anon; create role authenticated; create schema auth; create schema crm_private;
 create table auth.users(id uuid primary key);
 insert into auth.users values('${A}'),('${B}'),('${M}'),('${D}');
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create table public.user_roles(id uuid primary key, role text, disabled_at timestamptz);
 insert into public.user_roles values('${A}','broker',null),('${B}','broker',null),('${M}','manager',null),('${D}','admin',null);
 create function public.can_manage_commercial() returns boolean language sql stable security definer as $$ select exists(select 1 from public.user_roles where id=auth.uid() and disabled_at is null and role in ('broker','manager','admin')) $$;
 create table public.clients(id bigint primary key,broker_id uuid,deleted_at timestamptz);
 create table public.properties(id bigint primary key,owner_id uuid,broker_id uuid,deleted_at timestamptz);
 create table public.proposals(id bigint primary key,client_id bigint references clients,property_id bigint references properties,broker_id uuid);
 insert into clients values(1,'${A}',null),(2,'${B}',null);
 insert into properties values(1,'${A}','${A}',null),(2,'${B}','${B}',null);
 insert into proposals values(1,1,1,'${A}'),(2,2,2,'${B}'),(3,null,1,'${A}'),(4,2,1,'${A}'),(5,1,2,'${A}');
 create table public.notifications(id bigint generated always as identity primary key,user_id uuid,title text,description text,type text,entity_type text,entity_id bigint,target_path text,event_key text);
 create unique index crm_notification_idempotency on notifications(user_id,event_key) where event_key is not null;
 alter table notifications enable row level security;
 create policy owner on notifications for select to authenticated using(user_id=auth.uid());
 grant usage on schema auth,crm_private to authenticated,anon;
 grant select on notifications to authenticated;
 `);
 await db.exec(fs.readFileSync('supabase/proposed/crm_closing_cases_v1.sql','utf8'));
 const as=async(id,role='authenticated')=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id??'']);await db.exec(`set role ${role}`);};
 const command=async(payload,key=randomUUID())=>(await db.query('select public.crm_closing_command($1,$2::jsonb) result',[key,JSON.stringify(payload)])).rows[0].result;
 const detail=async id=>(await db.query('select public.crm_closing_detail($1) result',[id])).rows[0].result;
 const denied=async fn=>assert.rejects(fn,e=>e.code==='42501');
 await as(A);
 return {db,as,command,detail,denied};
}
test('real database: persistent create/list/checklist/deadline/phases/history/replay and conflicts',async()=>{
 const {db,command,detail}=await setup();
 try {
 const key=randomUUID(),payload={action:'create',proposal_id:1,kind:'documentacao',due_at:due};
 const c=await command(payload,key);
 assert.deepEqual(await command(payload,key),c);
 await assert.rejects(()=>command({...payload,kind:'financiamento'},key),e=>e.code==='PT409');
 assert.equal((await db.query('select * from crm_closing_list()')).rows.length,1);
 await command({action:'add_item',case_id:c.case_id,revision:1,label:'identidade',due_at:due});
 let d=await detail(c.case_id), item=d.items[0];
 assert.equal(d.case.revision,2); assert.equal(item.revision,1);
 await assert.rejects(()=>command({action:'deadline',case_id:c.case_id,revision:1,due_at:due}),e=>e.code==='PT409');
 const mark={action:'mark_item',case_id:c.case_id,revision:2,item_id:item.id,item_revision:1,status:'conferido',due_at:due};
 const mk=randomUUID(); await command(mark,mk); assert.equal((await command(mark,mk)).revision,3);
 await assert.rejects(()=>command({...mark,revision:3}),e=>e.code==='PT409');
 await command({action:'deadline',case_id:c.case_id,revision:3,due_at:'2026-12-21T12:00:00Z'});
 await assert.rejects(()=>command({action:'phase',case_id:c.case_id,revision:4,phase:'concluido'}),e=>e.code==='22023');
 let revision=4;
 for(const phase of ['pendencia','coleta','analise','aprovado','concluido']) await command({action:'phase',case_id:c.case_id,revision:revision++,phase});
 d=await detail(c.case_id);
 assert.equal(d.case.phase,'concluido'); assert.equal(d.history.length,9);
 assert.ok(d.history.every(h=>h.actor_id===A));
 assert.equal(d.history[0].snapshot.items.length,0); assert.equal(d.history[1].snapshot.items[0].status,'pendente');
 assert.equal(d.items[0].status,'conferido'); assert.equal(d.items[0].revision,2);
 assert.equal((await db.query('select * from notifications')).rows.length,9);
 assert.ok((await db.query('select target_path from notifications')).rows.every(n=>n.target_path==='/admin/fechamento'));
 await assert.rejects(()=>command({action:'deadline',case_id:c.case_id,revision:9,due_at:due}),e=>e.code==='22023');
 } finally {await db.close();}
});
test('real database: ownership boundaries, manager/admin no private portfolio, anon SQLSTATE 42501',async()=>{
 const {db,as,command,detail,denied}=await setup();
 try {
 const payload={action:'create',proposal_id:1,kind:'financiamento',due_at:due}, key=randomUUID();
 const c=await command(payload,key);
 for(const proposal_id of [2,3,4,5,999]) await denied(()=>command({...payload,proposal_id}));
 for(const id of [B,M,D]) {
  await as(id);
  assert.equal((await db.query('select * from crm_closing_list()')).rows.length,0);
  for(const table of ['crm_closing_cases','crm_closing_items','crm_closing_history']) assert.equal((await db.query(`select * from ${table}`)).rows.length,0);
  await denied(()=>detail(c.case_id));
  await denied(()=>command({action:'phase',case_id:c.case_id,revision:1,phase:'analise'}));
  await denied(()=>command(payload));
 }
 await as(null,'anon');
 await denied(()=>command(payload)); await denied(()=>detail(c.case_id));
 await denied(()=>db.query('select * from crm_closing_list()'));
 await as(null); await denied(()=>command(payload));
 await as(A);
 await denied(()=>db.query(`insert into crm_closing_cases(owner_id,proposal_id,client_id,property_id,kind,due_at) values($1,1,1,1,'documentacao',$2)`,[A,due]));
 await denied(()=>db.query('update crm_closing_cases set revision=20 where id=$1',[c.case_id]));
 await denied(()=>db.query('delete from crm_closing_history where case_id=$1',[c.case_id]));
 await denied(()=>db.query('select * from crm_closing_requests'));
 await db.exec('reset role'); await db.exec('update proposals set client_id=2 where id=1'); await as(A);
 await denied(()=>detail(c.case_id)); await denied(()=>command(payload,key));
 assert.equal((await db.query('select * from crm_closing_list()')).rows.length,0);
 } finally {await db.close();}
});
test('real database: validation rollback, pending checklist, cancellation and immutable history',async()=>{
 const {db,as,command,detail,denied}=await setup();
 try {
 const c=await command({action:'create',proposal_id:1,kind:'financiamento',due_at:due});
 await assert.rejects(()=>command({action:'add_item',case_id:c.case_id,revision:1,label:'person.pdf',due_at:due}),e=>e.code==='23514');
 await assert.rejects(()=>command({action:'deadline',case_id:c.case_id,revision:1,due_at:due,owner_id:B}),e=>e.code==='22023');
 assert.equal((await detail(c.case_id)).history.length,1);
 await command({action:'phase',case_id:c.case_id,revision:1,phase:'analise'});
 await assert.rejects(()=>command({action:'phase',case_id:c.case_id,revision:2,phase:'aprovado'}),e=>e.code==='22023');
 await command({action:'add_item',case_id:c.case_id,revision:2,label:'retorno',due_at:due});
 await assert.rejects(()=>command({action:'phase',case_id:c.case_id,revision:3,phase:'aprovado'}),e=>e.code==='22023');
 await command({action:'phase',case_id:c.case_id,revision:3,phase:'cancelado'});
 assert.equal((await detail(c.case_id)).case.phase,'cancelado');
 await db.exec('reset role');
 await denied(()=>db.query('update crm_closing_history set action=\'tamper\' where case_id=$1',[c.case_id]));
 await db.exec(`update user_roles set disabled_at=now() where id='${A}'`); await as(A);
 await denied(()=>detail(c.case_id));
 } finally {await db.close();}
});
test('real database: due notifications are owner-only, bounded and idempotent',async()=>{
 const {db,as,command,denied}=await setup();
 try {
 await command({action:'create',proposal_id:1,kind:'documentacao',due_at:'2000-01-01T00:00:00Z'});
 const notify=async()=> (await db.query('select crm_closing_followups() n')).rows[0].n;
 for(const id of [B,M,D]) {await as(id); assert.equal(await notify(),0);}
 await as(A); assert.equal(await notify(),1); assert.equal(await notify(),0);
 assert.equal((await db.query('select * from notifications')).rows.length,2);
 assert.ok((await db.query('select target_path from notifications')).rows.every(n=>n.target_path==='/admin/fechamento'));
 await as(null,'anon'); await denied(notify);
 } finally {await db.close();}
});
test('real database: item replay, cross-case item denial, rescheduling and dispensation',async()=>{
 const {db,as,command,detail,denied}=await setup();
 try {
 const c=await command({action:'create',proposal_id:1,kind:'financiamento',due_at:due});
 const add={action:'add_item',case_id:c.case_id,revision:1,label:'formulario',due_at:due}, key=randomUUID();
 await command(add,key); await command(add,key);
 let d=await detail(c.case_id); assert.equal(d.items.length,1); assert.equal(d.history.length,2);
 const ownItem=d.items[0];
 await as(B); const b=await command({action:'create',proposal_id:2,kind:'documentacao',due_at:due});
 await command({action:'add_item',case_id:b.case_id,revision:1,label:'imovel',due_at:due});
 const foreignItem=(await detail(b.case_id)).items[0];
 await as(A);
 await denied(()=>command({action:'mark_item',case_id:c.case_id,revision:2,item_id:foreignItem.id,item_revision:1,status:'conferido',due_at:due}));
 await command({action:'mark_item',case_id:c.case_id,revision:2,item_id:ownItem.id,item_revision:1,status:'dispensado',due_at:'2026-12-22T12:00:00Z'});
 d=await detail(c.case_id); assert.equal(d.items[0].status,'dispensado'); assert.match(d.items[0].due_at,/2026-12-22/);
 assert.equal(d.history.length,3); assert.equal(d.history[2].snapshot.items[0].revision,2);
 await denied(()=>db.query('update crm_closing_items set status=\'pendente\' where id=$1',[ownItem.id]));
 await denied(()=>db.query('insert into notifications(user_id,title) values($1,\'fake\')',[B]));
 } finally {await db.close();}
});
test('real database: stable bounded pagination and deleted relationship denial',async()=>{
 const {db,as,command,detail,denied}=await setup();
 try {
 const c=await command({action:'create',proposal_id:1,kind:'documentacao',due_at:due});
 await db.exec('reset role');
 await db.query(`insert into crm_closing_cases(owner_id,proposal_id,client_id,property_id,kind,due_at) select $1,1,1,1,'documentacao',$2 from generate_series(1,100)`,[A,due]);
 await as(A);
 const first=(await db.query('select * from crm_closing_list()')).rows;
 assert.equal(first.length,100);
 const last=first.at(-1);
 const second=(await db.query('select * from crm_closing_list($1,$2)',[last.created_at,last.id])).rows;
 assert.equal(second.length,1); assert.equal(new Set([...first,...second].map(x=>x.id)).size,101);
 await db.exec('reset role'); await db.exec('update properties set deleted_at=now() where id=1'); await as(A);
 await denied(()=>detail(c.case_id));
 await denied(()=>command({action:'deadline',case_id:c.case_id,revision:1,due_at:due}));
 assert.equal((await db.query('select * from crm_closing_list()')).rows.length,0);
 } finally {await db.close();}
});
test('database serialization failures propagate as 40001, not business PT409',async()=>{
 const {db,as,command}=await setup();
 try {
 await db.exec('reset role');
 // Fault injection verifies the RPC never catches/remaps database serialization errors.
 await db.exec(`create function public.closing_test_serialization() returns trigger language plpgsql as $$
 begin raise serialization_failure using message='Injected database serialization failure'; end $$;
 create trigger closing_test_serialization before insert on crm_closing_history for each row execute function public.closing_test_serialization();`);
 await as(A);
 await assert.rejects(()=>command({action:'create',proposal_id:1,kind:'documentacao',due_at:due}),e=>e.code==='40001');
 assert.equal((await db.query('select * from crm_closing_list()')).rows.length,0);
 } finally {await db.close();}
});
