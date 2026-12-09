import assert from "node:assert/strict";

export const OWNER = "11111111-1111-4111-8111-111111111111";
export const BROKER = "33333333-3333-4333-8333-333333333333";
export const CAPABILITY = "a".repeat(64);
export const SLOT = "2090-01-01T12:00:00Z";

// Fresh synthetic database, complete historical fixture + all 15 release units.
// The harness owns transport and scheduling; this module never opens a network.
export const ingressFixtureSQL = `
insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic ingress concurrency');
insert into auth.users(id,email) values('${OWNER}','ingress-owner@example.invalid'),('${BROKER}','ingress-broker@example.invalid');
insert into user_roles(id,role) values('${OWNER}','admin'),('${BROKER}','broker');
insert into brokers(id,name) values('${BROKER}','Synthetic ingress broker');
set request.jwt.claim.sub='${OWNER}';
set role authenticated;
select crm_save_campaign(null,'{"name":"Synthetic ingress Meta","scope":"company","platform":"meta","objective":"leads","entry_channel":"native_form","status":"active","routing":"broker","destination_broker_id":"${BROKER}"}');
select crm_save_campaign(null,'{"name":"Synthetic ingress landing","scope":"company","platform":"organic","objective":"leads","entry_channel":"site","status":"active","routing":"broker","destination_broker_id":"${BROKER}"}');
reset role;
insert into crm_private.meta_lead_approvals(page_id,form_id,owner_id,campaign_id,enabled)
select '1','2','${OWNER}',id,true from crm_campaigns where name='Synthetic ingress Meta';
set role authenticated;
select crm_bind_meta_leads('1','2',(select id from crm_campaigns where name='Synthetic ingress Meta'),'configured_owner',true,true);
select crm_create_landing_binding((select id from crm_campaigns where name='Synthetic ingress landing'),'${CAPABILITY}',now()+interval '1 day','configured_owner',true);
reset role;
insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id)
overriding system value values(900001,'Synthetic ingress property','synthetic-ingress-property','Synthetic','City','casas',100000,'${BROKER}','${BROKER}');
insert into clients(id,name,phone,broker_id) values(900001,'Synthetic ingress client','83990009999','${BROKER}');
-- Force one exact minute, including near a real clock-minute boundary.
create function crm_private.test_ingress_fixed_due() returns trigger language plpgsql as
$$begin new.due_at:='${SLOT}';return new;end$$;
create trigger aaa_test_ingress_fixed_due before insert on tasks for each row execute function crm_private.test_ingress_fixed_due();
`;

const meta = (event, phone) => `set local role service_role;select crm_ingest_meta_lead('1','2','${event}','Synthetic ingress','${phone}');`;
const landing = (event, phone) => `set local role service_role;select crm_capture_landing_lead('${CAPABILITY}','00000000-0000-4000-8000-${String(event).padStart(12,"0")}','Synthetic ingress','${phone}','{}',true,'${String(event).padStart(64,"0")}');`;
const task = title => `set local role authenticated;set local request.jwt.claim.sub='${BROKER}';insert into tasks(title,broker_id,due_at) values('${title}','${BROKER}','${SLOT}');`;
const visit = `set local role authenticated;set local request.jwt.claim.sub='${BROKER}';insert into visits(client_id,property_id,broker_id,scheduled_at) values(900001,900001,'${BROKER}','${SLOT}');`;

// execute(sql) -> scalar text, superuser, independent committed command.
// race(first,second) -> [{ok,output},{ok,output}], independent transactions.
// First must reach an uncommitted post-statement barrier before second starts.
// Preserve errors/SQLSTATE in output; use READ COMMITTED and ON_ERROR_STOP.
export async function runIngressConcurrency({ execute, race }) {
  const checks = [];
  const scalar = async query => Number((await execute(query)).trim());
  const success = async (name, first, second, expected) => {
    const results = await race(first, second);
    assert.ok(results.every(r => r.ok), name + ": " + JSON.stringify(results));
    assert.equal(await scalar("select count(*) from leads"), expected);
    assert.equal(await scalar("select count(*) from tasks where not reserves_schedule"), expected);
    assert.equal(await scalar(`select count(*) from tasks where due_at='${SLOT}' and broker_id='${BROKER}' and not reserves_schedule`), expected);
    assert.equal(await scalar("select count(*) from crm_lead_attributions"), expected);
    assert.equal(await scalar("select count(*) from lead_assignments"), expected);
    assert.equal(await scalar("select count(*) from notifications where type='lead_atribuido'"), expected);
    checks.push(name);
  };
  await success("Meta + Meta preserve both leads and tasks", meta(101,"83990000001"),meta(102,"83990000002"),2);
  await success("landing + landing preserve both leads and tasks", landing(201,"83990000003"),landing(202,"83990000004"),4);
  await success("Meta + landing preserve both leads and tasks", meta(103,"83990000005"),landing(203,"83990000006"),6);
  await success("Meta replay is globally idempotent", meta(104,"83990000007"),meta(104,"83990000007"),7);
  await success("landing replay is idempotent", landing(204,"83990000008"),landing(204,"83990000008"),8);
  const collision = await race(meta(105,"83990000009"),landing(205,"83990000009"));
  assert.equal(collision.filter(r=>r.ok).length,1,JSON.stringify(collision));
  assert.match(collision.find(r=>!r.ok).output,/22023/);
  assert.equal(await scalar("select count(*) from leads"),9);
  assert.equal(await scalar("select count(*) from tasks where not reserves_schedule"),9);
  assert.equal(await scalar("select count(*) from crm_private.landing_capture_receipts"),4,"losing receipt rolls back");
  checks.push("same canonical phone rejects atomically without orphan receipt");
  await execute("begin;" + meta(106,"83990000010") + meta(107,"83990000011") + "commit;");
  assert.equal(await scalar("select count(*) from leads"),11);
  assert.equal(await scalar("select count(*) from tasks where not reserves_schedule"),11);
  assert.equal(await scalar("select count(distinct due_at) from tasks"),1);
  checks.push("two distinct Meta calls in one transaction preserve same-instant followups");
  const booking = await race(task("Exclusive first"),task("Exclusive second"));
  assert.equal(booking.filter(r=>r.ok).length,1,JSON.stringify(booking));
  assert.match(booking.find(r=>!r.ok).output,/PT409/);
  checks.push("exclusive task + task still reject concurrent booking");
  await execute("delete from tasks where reserves_schedule");
  const cross = await race(visit,task("Exclusive cross type"));
  assert.equal(cross.filter(r=>r.ok).length,1,JSON.stringify(cross));
  assert.match(cross.find(r=>!r.ok).output,/PT409/);
  checks.push("visit + exclusive task still reject concurrent booking");
  // Visit RPC has its own precheck, in addition to the shared trigger.
  await execute(`begin;set local role authenticated;set local request.jwt.claim.sub='${BROKER}';
select crm_visit_outcome_record((select id from visits where client_id=900001),0,'00000000-0000-4000-8000-000000009001',
'{"client_id":900001,"property_id":900001,"outcome":"confirmed","result":"Synthetic confirmation","reason":"Synthetic check","scheduled_at":"${SLOT}","occurred_at":null,"followup_due_at":null,"followup_title":null}');commit;`);
  checks.push("visit RPC ignores commercial followups in its own precheck");
  return checks;
}
