// Official CLI planning against a NEW synthetic loopback database only.
import { spawnSync } from 'node:child_process';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
if(process.argv.length!==4)throw Error('Explicit prepared workspace and official CLI executable required');
const workspace=resolve(process.argv[2]), cli=resolve(process.argv[3]);
const manifest=JSON.parse(await readFile(join(workspace,'release-manifest.json'),'utf8'));
if(manifest.units.length!==15||manifest.baseline_crm_history.length!==26||manifest.units.at(-1).file!=='supabase/proposed/crm_operational_business_release_v1.sql')throw Error('Frozen manifest differs');
const database='crm_dryrun26_'+randomUUID().replaceAll('-','');
const artifacts=join(process.env.LOCALAPPDATA,'PrivilegeCRM-Operations/review-fixes-20261209',database);await mkdir(artifacts,{recursive:true});
const env={...process.env,PGHOST:'127.0.0.1',PGPORT:'55439',PGUSER:'crm_test_owner',PGDATABASE:database,PGCONNECT_TIMEOUT:'5'};
for(const key of ['PGPASSWORD','PGPASSFILE','PGSERVICE','PGSERVICEFILE','PGOPTIONS','SUPABASE_ACCESS_TOKEN','SUPABASE_DB_PASSWORD','SUPABASE_YES','SUPABASE_CLI_BINARY_OVERRIDE'])delete env[key];
function sql(text,db=database){const r=spawnSync('C:/Program Files/PostgreSQL/17/bin/psql.exe',['-X','-w','-qAt','-v','ON_ERROR_STOP=1','-d',db],{env,input:text,encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024});if(r.status!==0)throw Error('Synthetic baseline preparation failed');return r.stdout.trim();}
sql(`create database ${database}`,'postgres');
sql((await readFile('tests/fixtures/crm-schema-20261019.sql','utf8')).replace('create role anon; create role authenticated;',''));
const files=(await readdir('supabase/migrations')).filter(f=>/^\d{14}_.*\.sql$/.test(f)).sort();
for(const f of files.slice(11))sql(await readFile(join('supabase/migrations',f),'utf8'));
sql(await readFile('supabase/historical/20261126200403_crm_restricted_preview_capabilities.sql','utf8'));
sql('alter table supabase_migrations.schema_migrations add column statements text[], add column name text;');
for(const row of manifest.baseline_crm_history){if(!/^\d{14}$/.test(row.version)||!/^\w+$/.test(row.name))throw Error('Unexpected historical identifier');sql(`insert into supabase_migrations.schema_migrations(version,name) values('${row.version}','${row.name}') on conflict(version) do update set name=excluded.name;`);}
if(sql('select count(*) from supabase_migrations.schema_migrations')!=='26')throw Error('Full 26-version synthetic history missing');
const url=`postgresql://crm_test_owner@127.0.0.1:55439/${database}?sslmode=disable`;
const r=spawnSync(cli,['db','push',`--remote=${url}`,'--dry-run','--skip-vault','--workdir',workspace],{env,encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024});
await writeFile(join(artifacts,'official-cli.private.log'),r.stdout+'\n'+r.stderr);
const output=r.stdout+'\n'+r.stderr;
if(r.status!==0)throw Error('Official CLI dry-run failed; no migration attempted');
const listed=[...output.matchAll(/\b(\d{14}_[A-Za-z0-9_]+\.sql)\b/g)].map(m=>m[1]);
const unique=[...new Set(listed)], expected=manifest.units.map(u=>u.migration_file);
if(JSON.stringify(unique)!==JSON.stringify(expected))throw Error('Dry-run must list precisely the 15 frozen units in order');
if(sql('select count(*) from supabase_migrations.schema_migrations')!=='26'||sql("select to_regclass('public.crm_housing_versions') is null and to_regclass('crm_private.meta_lead_bindings') is null and to_regclass('public.crm_sale_commissions') is null")!=='t')throw Error('Dry-run unexpectedly changed synthetic database');
const result={status:'PASS',tool:manifest.cli_version,scope:'official CLI dry-run on native PostgreSQL17.11 synthetic loopback baseline; NOT remote dry-run',historical_count:26,new_units:unique.length,listed:unique,business_last:unique.at(-1)===expected.at(-1),remote_sql_executed:false,sql_applied:false,database_preserved:true};
await writeFile(join(workspace,'dry-run.sanitized.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result));
