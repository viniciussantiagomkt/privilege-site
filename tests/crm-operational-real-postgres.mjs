import { spawn } from 'node:child_process';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import assert from 'node:assert/strict';

process.on('uncaughtException', () => { console.log(JSON.stringify({fatal:true,status:'FAIL',reason:'runner infrastructure failure'})); process.exit(2); });

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--root')) throw Error('Usage: node tests/crm-operational-real-postgres.mjs [--root source-repository]');
const root = resolve(args[1] || fileURLToPath(new URL('..', import.meta.url)));
const database = 'crm_realpg_' + randomUUID().replaceAll('-', '');
const directory = join(process.env.LOCALAPPDATA, 'PrivilegeCRM-Operations/review-fixes-20261209', database);
const psql = 'C:/Program Files/PostgreSQL/17/bin/psql.exe';
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', M = '33333333-3333-4333-8333-333333333333';
const q = v => "'" + String(v).replaceAll("'", "''") + "'";
const json = v => q(JSON.stringify(v)) + '::jsonb';
const results = [], hashes = [];
let historicalLedger = null;
let sessions = 0;
await mkdir(directory, { recursive: true });
function sql(statement, db = database, options = {}) {
  return startSql(statement, db, options).result;
}
function startSql(statement, db = database, { keepOpen = false, applicationName = 'crm-realpg' } = {}) {
  sessions++;
  const barriers = new Map(['CRM_HOLDER_READY','CRM_WAITER_BLOCKED'].map(name => {
    let signal; const promise = new Promise(resolveBarrier => { signal = resolveBarrier; });
    return [name, { promise, signal }];
  }));
  let child, ended = false;
  const result = new Promise((resolveResult, reject) => {
    const env = { ...process.env, PGHOST: '127.0.0.1', PGPORT: '55439', PGUSER: 'crm_test_owner', PGDATABASE: db, PGAPPNAME: applicationName, PGPASSFILE: join(directory, 'no-password-file'), PGSERVICEFILE: join(directory, 'no-service-file'), PGCONNECT_TIMEOUT: '5', PGOPTIONS: '-c statement_timeout=30000 -c lock_timeout=15000' };
    delete env.PGPASSWORD; delete env.PGSERVICE;
    child = spawn(psql, ['-X', '-w', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'], { env, windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill(), 45000);
    child.stdout.on('data', b => out += b); child.stderr.on('data', b => {
      err += b;
      for (const [name, barrier] of barriers) if (err.includes(`00000: ${name}`)) barrier.signal();
    });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(Object.assign(Error('psql failed'), { code: err.match(/ERROR:\s+([A-Z0-9]{5}):/)?.[1] || 'PROCESS', privateDetail: err }));
      resolveResult(out.trim());
    });
    child.stdin.on('error', () => {});
    if (keepOpen) child.stdin.write(statement + '\n');
    else { ended = true; child.stdin.end(statement); }
  });
  return {
    result,
    write: text => child.stdin.write(text + '\n'),
    end: text => { if (!ended) { ended = true; child.stdin.end(text + '\n'); } },
    async barrier(name) {
      let timer;
      try {
        await Promise.race([barriers.get(name).promise,
          result.then(() => { throw Error('Session ended before barrier'); }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Session barrier timed out')), 10000); })]);
      } finally { clearTimeout(timer); }
    },
  };
}
async function actor(id, expression, { role = 'authenticated', at, applicationName } = {}) {
  const wait = at ? `do $$begin perform pg_sleep(greatest(0,extract(epoch from (${q(at)}::timestamptz-clock_timestamp()))));end$$;` : '';
  const output = await sql(`begin; set local role ${role}; set local "request.jwt.claim.sub"=${q(id || '')}; set local "request.jwt.claims"=${q(JSON.stringify({sub:id,role}))}; ${wait} select (${expression})::text; commit;`, database, {applicationName});
  return output ? JSON.parse(output) : null;
}
const rpc = (id, name, payload, key = randomUUID(), options) => actor(id, `${name}(${q(key)},${json(payload)})`, options);
async function check(name, fn) {
  try { const evidence = await fn(); results.push({ test: name, status: 'PASS', ...(evidence ? { evidence } : {}) }); }
  catch (e) { results.push({ test: name, status: 'FAIL', sqlstate: e.code || null, assertion: e.code === 'ERR_ASSERTION' ? 'assertion failed' : 'execution failed' }); await writeFile(join(directory, `failure-${results.length}.txt`), e.privateDetail || e.stack); }
  console.log(JSON.stringify(results.at(-1)));
}
async function denied(fn, code) { await assert.rejects(fn, e => e.code === code); }
async function race(fn) {
  const at = new Date(Date.now() + 1800).toISOString();
  return Promise.allSettled([fn(at, 0), fn(at, 1)]);
}
async function heldConflict(mutation, contender, expectedCode) {
  const tag = 'crm-waiter-' + randomUUID();
  const holder = startSql(`begin; ${mutation}; do $$begin raise notice 'CRM_HOLDER_READY';end$$;`, database, { keepOpen:true });
  const settle = promise => promise.then(value => ({value}), error => ({error}));
  const holding = settle(holder.result);
  let competing;
  try {
    await holder.barrier('CRM_HOLDER_READY');
    competing = settle(contender(tag));
    // Observe the wait from the holder itself: exactly two database sessions.
    holder.write(`do $$declare deadline timestamptz:=clock_timestamp()+interval '6 seconds';begin
      loop
        perform pg_stat_clear_snapshot();
        if exists(select 1 from pg_stat_activity where application_name=${q(tag)}
          and pg_backend_pid()=any(pg_blocking_pids(pid))) then
          raise notice 'CRM_WAITER_BLOCKED'; return;
        end if;
        if clock_timestamp()>deadline then raise exception 'Competing session did not wait for holder';end if;
        perform pg_sleep(0.05);
      end loop;
    end$$;`);
    await holder.barrier('CRM_WAITER_BLOCKED');
    holder.end('commit;');
    const committed = await holding;
    if (committed.error) throw committed.error;
    const outcome = await competing;
    assert.equal(outcome.error?.code, expectedCode);
    return { competing_connections:2, blocking_verified:true, holder_committed:true, sqlstate:expectedCode };
  } finally {
    holder.end('rollback;');
    await holding;
    if (competing) await competing;
  }
}
async function load(relative, transform = x => x) {
  const bytes = await readFile(join(root, relative));
  hashes.push({ file: relative, sha256: createHash('sha256').update(bytes).digest('hex') });
  await sql(transform(bytes.toString('utf8')));
}
async function loadHistoricalFixture(relative) {
  await load(relative);
  const version = relative.split('/').at(-1).slice(0, 14);
  assert.match(version, /^\d{14}$/);
  // Synthetic local fixture bookkeeping after successful SQL, not CLI/remote repair.
  await sql(`insert into supabase_migrations.schema_migrations(version) values(${q(version)})`);
}
let ready = false;
await check('bootstrap: native PG17, historical 26 and ordered proposals 15', async () => {
  assert.equal(await sql("select (current_setting('server_version_num')::int/10000=17 and inet_server_port()=55439)::text", 'postgres'), 'true');
  await sql(`create database ${database}`, 'postgres');
  // Cluster roles are shared; serialize only fixture role creation across concurrent runners.
  await sql("begin; select pg_advisory_xact_lock(55439017); do $$begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon;end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated;end if; if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin;end if;end$$; commit;");
  await load('tests/fixtures/crm-schema-20261019.sql', s => s.replace('create role anon; create role authenticated;', ''));
  const files = (await readdir(join(root, 'supabase/migrations'))).filter(f => /^\d{14}_.+\.sql$/.test(f)).sort();
  assert.equal(files.length, 25);
  const existing = (await sql('select version from supabase_migrations.schema_migrations order by version')).split('\n').map(s => s.trim());
  assert.deepEqual(existing, files.slice(0, 11).map(f => f.slice(0, 14)));
  for (const file of files.slice(11)) await loadHistoricalFixture('supabase/migrations/' + file);
  await loadHistoricalFixture('supabase/historical/20261126200403_crm_restricted_preview_capabilities.sql');
  const { buildReleasePlan, RELEASE_FILES } = await import(pathToFileURL(join(root, 'scripts/crm-operational-release-plan.mjs')));
  const plan = await buildReleasePlan(root);
  const versions = (await sql('select version from supabase_migrations.schema_migrations order by version')).split('\n').map(s => s.trim());
  assert.equal(versions.length, 26);
  assert.deepEqual(versions, plan.baseline_crm_history.map(row => row.version).sort());
  historicalLedger = { source:'synthetic-local-fixture-not-cli', verified_before_proposals:true, fixture_versions:11, recorded_after_successful_load:15, versions };
  assert.equal(RELEASE_FILES.length, 15); assert.equal(RELEASE_FILES.at(-1), 'crm_operational_business_release_v1.sql');
  for (const file of RELEASE_FILES) await load('supabase/proposed/' + file);
  ready = true;
});
if (ready) {
  await check('independent native PostgreSQL backend sessions', async () => {
    const settled = await race(at => actor(A,'to_jsonb(pg_backend_pid())',{at}));
    assert.ok(settled.every(r => r.status === 'fulfilled'));
    assert.notEqual(settled[0].value, settled[1].value);
  });
  await check('seed synthetic actors and valid references', async () => {
    await sql(`insert into organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic');
      insert into auth.users(id,email) values(${q(A)},'a@example.invalid'),(${q(B)},'b@example.invalid'),(${q(M)},'m@example.invalid');
      insert into user_roles(id,role) values(${q(A)},'broker'),(${q(B)},'broker'),(${q(M)},'manager');
      insert into brokers(id,name,active) values(${q(A)},'Synthetic A',true),(${q(B)},'Synthetic B',true);
      insert into clients(id,name,broker_id) values(1,'Synthetic',${q(A)});
      insert into properties(id,title,slug,description,location,category,price,owner_id,broker_id) overriding system value values(1,'Synthetic','realpg-synthetic','Synthetic','Synthetic','casas','500000',${q(A)},${q(A)});
      begin; set local "request.jwt.claim.sub"=${q(A)};
      insert into proposals(id,client_id,property_id,broker_id,value) values(100,1,1,${q(A)},500000);
      insert into sales(id,client_id,property_id,broker_id,value) values(100,1,1,${q(A)},500000); commit;`);
  });
  const proposal = {client_id:1,property_id:1,value:'500000.00'};
  let closingCase;
  await check('simultaneous idempotent proposal requests: one durable result', async () => {
    const key = randomUUID();
    const settled = await race(at => actor(A, `crm_save_proposal(null,0,${q(key)},${json(proposal)})`, {at}));
    assert.ok(settled.every(r => r.status === 'fulfilled'));
    assert.deepEqual(settled[0].value, settled[1].value);
    await denied(() => actor(A, `crm_save_proposal(null,0,${q(key)},${json({...proposal,value:'500001.00'})})`), 'PT409');
  });
  await check('simultaneous proposal CAS: exactly one winner and stale PT409', async () => {
    const p = await actor(A, `crm_save_proposal(null,0,${q(randomUUID())},${json(proposal)})`);
    const settled = await race(at => actor(A, `crm_save_proposal(${p.id},${p.workflow_revision},${q(randomUUID())},${json({...proposal,value:'500002.00'})})`, {at}));
    assert.equal(settled.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(settled.find(r => r.status === 'rejected')?.reason.code, 'PT409');
  });
  await check('commission receipts: simultaneous replay, exact cents and stale PT409', async () => {
    const c = await rpc(A,'crm_sale_commission_command',{op:'create',sale_id:'100',sale_revision:1,currency:'BRL',total_cents:'10001',reason:'Synthetic negotiated',installments:[{cents:'10001',due_date:'2090-01-01'}]});
    await actor(M,"crm_review_sale(100,1,'confirmed','Synthetic review')");
    await rpc(M,'crm_sale_commission_command',{op:'approve',id:c.id,expected_revision:1,sale_revision:1,reason:'Synthetic approval'});
    const [detail] = await actor(A,`crm_sale_commission_read(${q(c.id)},null)`);
    const payload = {op:'receipt',id:c.id,expected_revision:detail.revision,sale_revision:1,installment_id:detail.installments[0].id,cents:'2001',reason:'Synthetic receipt'};
    const key = randomUUID(), settled = await race(at => rpc(A,'crm_sale_commission_command',payload,key,{at}));
    assert.ok(settled.every(r => r.status === 'fulfilled')); assert.deepEqual(settled[0].value,settled[1].value);
    await denied(() => rpc(A,'crm_sale_commission_command',payload), 'PT409');
    assert.equal(await sql(`select sum(cents)::text from crm_sale_commission_movements where commission_id=${q(c.id)} and kind='receipt'`),'2001');
  });
  await check('closing completion rejects missing milestones with valid completed checklist', async () => {
    const c = await rpc(A,'crm_closing_command',{action:'create',proposal_id:100,kind:'documentacao',due_at:'2090-01-01T12:00:00Z'});
    closingCase = c.case_id;
    await rpc(A,'crm_closing_command',{action:'add_item',case_id:c.case_id,revision:1,label:'imovel',due_at:'2090-01-01T12:00:00Z'});
    const detail = await actor(A,`crm_closing_detail(${q(c.case_id)})`);
    await rpc(A,'crm_closing_command',{action:'mark_item',case_id:c.case_id,revision:2,item_id:detail.items[0].id,item_revision:1,status:'conferido',due_at:'2090-01-01T12:00:00Z'});
    await rpc(A,'crm_closing_command',{action:'phase',case_id:c.case_id,revision:3,phase:'analise'});
    await rpc(A,'crm_closing_command',{action:'phase',case_id:c.case_id,revision:4,phase:'aprovado'});
    await denied(() => rpc(A,'crm_closing_command',{action:'phase',case_id:c.case_id,revision:5,phase:'concluido'}),'22023');
    assert.equal(await sql(`select phase from crm_closing_cases where id=${q(c.case_id)}`),'aprovado');
  });
  await check('closing competition: held case and one missing expected milestone reject completion', async () => {
    assert.ok(closingCase);
    await rpc(A,'crm_closing_milestones_command',{action:'initialize',case_id:closingCase,revision:0});
    const stages = ['itbi','cartorio','registro_contrato','entrega'];
    for (const [index, stage] of stages.entries()) await rpc(A,'crm_closing_milestones_command',{
      action:'update',case_id:closingCase,revision:index+1,stage,status:'concluido',due_at:'2090-01-01T12:00:00Z',external_role:'nenhum',reference:'Synthetic checked',decision:'nao_informada',
    });
    // Deliberately incomplete synthetic DBA fixture; runtime command remains unmodified.
    const evidence = await heldConflict(`select id from crm_closing_cases where id=${q(closingCase)} for update;
      delete from crm_closing_milestones where case_id=${q(closingCase)} and stage='entrega'`,
      applicationName => rpc(A,'crm_closing_command',{action:'phase',case_id:closingCase,revision:5,phase:'concluido'},randomUUID(),{applicationName}), '22023');
    assert.equal(await sql(`select phase||':'||revision from crm_closing_cases where id=${q(closingCase)}`),'aprovado:5');
    assert.equal(await sql(`select count(*) from crm_closing_milestones where case_id=${q(closingCase)} and status='concluido'`),'3');
    return evidence;
  });
  await check('same-instant ingress: distinct real events create two followups', async () => {
    const campaign = await actor(M,`crm_save_campaign(null,${json({name:'Synthetic Meta',scope:'company',platform:'meta',objective:'leads',entry_channel:'native_form',status:'active',routing:'broker',destination_broker_id:A})})`);
    // Trusted DBA baseline only; runtime actors cannot provision external approvals.
    await sql(`insert into crm_private.meta_lead_approvals(page_id,form_id,owner_id,campaign_id,enabled) values('1','2',${q(M)},${campaign},true)`);
    await actor(M,`to_jsonb(crm_bind_meta_leads('1','2',${campaign},'configured_owner',true,true))`);
    // One transaction fixes now() to the same instant for both genuine ingress calls.
    await sql("begin; set local role service_role; select crm_ingest_meta_lead('1','2','301','Synthetic One','83999990001'); select crm_ingest_meta_lead('1','2','302','Synthetic Two','83999990002'); commit;");
    assert.equal(await sql("select count(*) from tasks where lead_id in(select lead_id from crm_private.meta_lead_receipts where provider_lead_id in('301','302'))"),'2');
    assert.equal(await sql("select count(distinct due_at) from tasks where lead_id in(select lead_id from crm_private.meta_lead_receipts where provider_lead_id in('301','302'))"),'1');
    const settled = await race(at => actor(null,"crm_ingest_meta_lead('1','2','301','Synthetic One','83999990001')",{role:'service_role',at}));
    assert.ok(settled.every(r => r.status === 'fulfilled' && r.value.replayed === true));
  });
  await check('simultaneous distinct ingress events: independent connections both create followups', async () => {
    const settled = await race((at, index) => actor(null,`crm_ingest_meta_lead('1','2',${q(303+index)},'Synthetic Independent',${q('8399999000'+(4+index))})`,{role:'service_role',at}));
    assert.ok(settled.every(r => r.status === 'fulfilled' && r.value.replayed === false));
    assert.equal(await sql("select count(*) from crm_private.meta_lead_receipts where provider_lead_id in('303','304') and lead_id is not null"),'2');
    assert.equal(await sql("select count(*) from crm_lead_attributions where lead_id in(select lead_id from crm_private.meta_lead_receipts where provider_lead_id in('303','304'))"),'2');
    assert.equal(await sql("select count(*) from tasks where not reserves_schedule and lead_id in(select lead_id from crm_private.meta_lead_receipts where provider_lead_id in('303','304'))"),'2');
  });
  await check('simultaneous ingress event replay: one lead and one attribution', async () => {
    const campaign = await actor(M,`crm_save_campaign(null,${json({name:'Synthetic concurrent Meta',scope:'company',platform:'meta',objective:'leads',entry_channel:'native_form',status:'active',routing:'broker',destination_broker_id:B})})`);
    await sql(`insert into crm_private.meta_lead_approvals(page_id,form_id,owner_id,campaign_id,enabled) values('11','12',${q(M)},${campaign},true)`);
    await actor(M,`to_jsonb(crm_bind_meta_leads('11','12',${campaign},'configured_owner',false,true))`);
    const settled = await race(at => actor(null,"crm_ingest_meta_lead('11','12','401','Synthetic Concurrent','83999990003')",{role:'service_role',at}));
    assert.ok(settled.every(r => r.status === 'fulfilled'));
    assert.deepEqual(settled.map(r=>r.value.replayed).sort(),[false,true]);
    assert.equal(await sql("select count(*) from leads where id in(select lead_id from crm_private.meta_lead_receipts where provider_lead_id='401')"),'1');
    assert.equal(await sql("select count(*) from crm_lead_attributions where lead_id in(select lead_id from crm_private.meta_lead_receipts where provider_lead_id='401')"),'1');
  });
  await check('consented lead transfer retains references and archives original followup', async () => {
    await sql(`insert into leads(id,name,phone,origin_type,broker_id) values(900,'Synthetic transfer','83988880001','personal',${q(A)});
      insert into tasks(title,lead_id,broker_id,due_at) values('Synthetic followup',900,${q(A)},'2092-01-01T12:00:00Z');`);
    const request = await actor(A,`crm_request_lead_transfer(900,${q(B)},'Synthetic consent')`);
    assert.equal(await actor(B,`crm_accept_lead_transfer(${request})`),true);
    assert.equal(await actor(B,`crm_accept_lead_transfer(${request})`),true);
    assert.equal(await sql('select broker_id from leads where id=900'),B);
    assert.equal(await sql('select count(*) from tasks where lead_id=900 and deleted_at is not null'),'1');
    await denied(() => actor(A,'crm_archive_lead(900)'),'42501');
    await actor(B,'crm_archive_lead(900)');
    assert.equal(await sql('select count(*) from leads where id=900 and deleted_at is not null'),'1');
    assert.equal(await sql('select count(*) from lead_assignments where lead_id=900'),'1');
  });
  await check('competing references: held client transfer blocks replay then denies after commit', async () => {
    await sql(`insert into clients(id,name,broker_id) values(2,'Synthetic concurrent transfer',${q(A)})`);
    const payload = {...proposal,client_id:2}, key = randomUUID();
    const saved = await actor(A,`crm_save_proposal(null,0,${q(key)},${json(payload)})`);
    const evidence = await heldConflict(`update clients set broker_id=${q(B)} where id=2`,
      applicationName => actor(A,`crm_save_proposal(null,0,${q(key)},${json(payload)})`,{applicationName}), '42501');
    assert.equal(await sql('select broker_id from clients where id=2'),B);
    assert.equal(await sql(`select workflow_revision from proposals where id=${saved.id}`),String(saved.workflow_revision));
    return evidence;
  });
  await check('competing references: held client archive blocks replay then denies after commit', async () => {
    await sql(`insert into clients(id,name,broker_id) values(3,'Synthetic concurrent archive',${q(A)})`);
    const payload = {...proposal,client_id:3}, key = randomUUID();
    const saved = await actor(A,`crm_save_proposal(null,0,${q(key)},${json(payload)})`);
    const evidence = await heldConflict(`set local role authenticated; set local "request.jwt.claim.sub"=${q(A)};
      select crm_archive_client(3)`,
      applicationName => actor(A,`crm_save_proposal(null,0,${q(key)},${json(payload)})`,{applicationName}), '42501');
    assert.equal(await sql('select (deleted_at is not null)::text from clients where id=3'),'true');
    assert.equal(await sql(`select workflow_revision from proposals where id=${saved.id}`),String(saved.workflow_revision));
    return evidence;
  });
  await check('references: client transfer denies proposal replay', async () => {
    const key = randomUUID(); await actor(A,`crm_save_proposal(null,0,${q(key)},${json(proposal)})`);
    await sql(`update clients set broker_id=${q(B)} where id=1`);
    try { await denied(() => actor(A,`crm_save_proposal(null,0,${q(key)},${json(proposal)})`),'42501'); }
    finally { await sql(`update clients set broker_id=${q(A)} where id=1`); }
  });
  await check('references: logical deletion denies new proposal and replay', async () => {
    const key = randomUUID(); await actor(A,`crm_save_proposal(null,0,${q(key)},${json(proposal)})`);
    await actor(A,'crm_archive_client(1)');
    await denied(() => actor(A,`crm_save_proposal(null,0,${q(randomUUID())},${json(proposal)})`),'42501');
    await denied(() => actor(A,`crm_save_proposal(null,0,${q(key)},${json(proposal)})`),'42501');
  });
}
const report = { format:'crm-real-postgres-v1', database, endpoint:'127.0.0.1:55439', source_root:root, sessions, sql_actors_not_http_auth:true, historical_ledger:historicalLedger, preserved:true, hashes, results };
await writeFile(join(directory,'results.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({summary:true,passed:results.filter(r=>r.status==='PASS').length,failed:results.filter(r=>r.status==='FAIL').length,database,artifacts:directory}));
process.exitCode = results.some(r=>r.status==='FAIL') ? 1 : 0;
