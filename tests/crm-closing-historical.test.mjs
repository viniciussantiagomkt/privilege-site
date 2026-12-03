import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
const readSql=file=>fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n');

test('historical fixture + all actual post-snapshot migrations: authenticated persistent closing flow',async()=>{
 const db=new PGlite();
 const A='00000000-0000-4000-8000-000000000011',B='00000000-0000-4000-8000-000000000012';
 try {
 await db.exec(readSql('tests/fixtures/crm-schema-20261019.sql'));
 await db.exec('create role service_role nologin');
 for(const file of fs.readdirSync('supabase/migrations').filter(f=>f>='20261019').sort()) await db.exec(readSql(`supabase/migrations/${file}`));
 await db.exec(`insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic local workspace');
 insert into auth.users(id,email) values('${A}','closing-a@example.invalid'),('${B}','closing-b@example.invalid');
 insert into user_roles(id,role) values('${A}','broker'),('${B}','broker');
 insert into brokers(id,name,active) values('${A}','Synthetic A',true),('${B}','Synthetic B',true);
 insert into clients(id,name,broker_id) values(1,'Synthetic client A','${A}'),(2,'Synthetic client B','${B}');
 insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id) overriding system value values
 (1,'Synthetic property A','closing-test-a','Synthetic','Synthetic','casas','1','${A}','${A}'),
 (2,'Synthetic property B','closing-test-b','Synthetic','Synthetic','casas','1','${B}','${B}');
 insert into proposals(id,client_id,property_id,broker_id) values(1,1,1,'${A}'),(2,2,2,'${B}');`);
 await db.exec(readSql('supabase/proposed/crm_closing_cases_v1.sql'));
 const as=async id=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);await db.exec('set role authenticated');};
 const command=async(payload,key=randomUUID())=>(await db.query('select crm_closing_command($1,$2::jsonb) r',[key,JSON.stringify(payload)])).rows[0].r;
 const detail=async id=>(await db.query('select crm_closing_detail($1) r',[id])).rows[0].r;
 await as(A);
 const due_at='2026-12-25T12:00:00Z';
 const c=await command({action:'create',proposal_id:1,kind:'documentacao',due_at});
 await command({action:'add_item',case_id:c.case_id,revision:1,label:'imovel',due_at});
 const item=(await detail(c.case_id)).items[0];
 const payload={action:'mark_item',case_id:c.case_id,revision:2,item_id:item.id,item_revision:1,status:'conferido',due_at};
 const key=randomUUID(); await command(payload,key); await command(payload,key);
 await command({action:'phase',case_id:c.case_id,revision:3,phase:'analise'});
 await command({action:'phase',case_id:c.case_id,revision:4,phase:'aprovado'});
 await command({action:'phase',case_id:c.case_id,revision:5,phase:'concluido'});
 assert.equal((await detail(c.case_id)).history.length,6);
 assert.equal((await db.query('select * from crm_closing_list()')).rows[0].phase,'concluido');
 assert.equal((await db.query("select * from notifications where type='closing_case'")).rows.length,6);
 assert.ok((await db.query("select target_path from notifications where type='closing_case'")).rows.every(n=>n.target_path==='/admin/fechamento'));
 await as(B);
 await assert.rejects(()=>detail(c.case_id),e=>e.code==='42501');
 await assert.rejects(()=>command({action:'create',proposal_id:1,kind:'documentacao',due_at}),e=>e.code==='42501');
 assert.equal((await db.query('select * from crm_closing_list()')).rows.length,0);
 } finally {await db.close();}
});
