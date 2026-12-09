// Preparation only. No connection, push, SQL execution, role/seed or deployment.
import { buildReleasePlan } from './crm-operational-release-plan.mjs';
import { mkdir, readdir, copyFile, writeFile, readFile, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
if(process.argv.length!==4)throw Error('Explicit NEW private workspace and official Supabase executable required');
const root=process.cwd(), target=resolve(process.argv[2]), cli=resolve(process.argv[3]);
const privateRoot=resolve(process.env.LOCALAPPDATA||'.','PrivilegeCRM-Operations');
const rel=relative(privateRoot,target);
if(!process.env.LOCALAPPDATA||!rel||rel.startsWith('..')||isAbsolute(rel))throw Error('Workspace must be new and private, outside repository');
try{await stat(target);throw Error('Existing workspace preserved; choose NEW directory');}catch(e){if(e.code!=='ENOENT')throw e;}
const env={...process.env};
for(const key of Object.keys(env))if(/^PG|SUPABASE_ACCESS_TOKEN|SUPABASE_DB_PASSWORD|SUPABASE_YES|SUPABASE_CLI_BINARY_OVERRIDE/.test(key))delete env[key];
function official(args){const r=spawnSync(cli,args,{cwd:target,env,encoding:'utf8',windowsHide:true});if(r.status!==0)throw Error('Official CLI preparation failed; no connection attempted');return r.stdout.trim();}
const plan=await buildReleasePlan(root);
await mkdir(target,{recursive:true});
const version=official(['--version']);
official(['init']);
const migrations=join(target,'supabase','migrations');await mkdir(migrations,{recursive:true});
for(const row of plan.baseline_crm_history){const file=`${row.version}_${row.name}.sql`;await copyFile(join(root,row.version==='20261126200403'?'supabase/historical':'supabase/migrations',file),join(migrations,file));}
const used=new Set(plan.baseline_crm_history.map(v=>v.version)), units=[];
for(const unit of plan.units){
 const before=new Set(await readdir(migrations));
 official(['migration','new',unit.file.split('/').at(-1).slice(0,-4)]);
 const created=(await readdir(migrations)).filter(f=>!before.has(f));
 if(created.length!==1||!/^\d{14}_/.test(created[0]))throw Error('CLI migration output ambiguous');
 const migration_version=created[0].slice(0,14);if(used.has(migration_version))throw Error('Duplicate version; preserve workspace and investigate');used.add(migration_version);
 const lf=(await readFile(join(root,unit.file),'utf8')).replace(/\r\n/g,'\n');
 await writeFile(join(migrations,created[0]),lf);
 units.push({...unit,migration_version,migration_file:created[0],canonical_bytes:Buffer.byteLength(lf),canonical_sha256:createHash('sha256').update(lf).digest('hex')});
 // CLI versions have second resolution. Never invent or rewrite generated versions.
 await new Promise(resolve=>setTimeout(resolve,1100));
}
if(used.size!==41||units.length!==15||units.at(-1).file!=='supabase/proposed/crm_operational_business_release_v1.sql')throw Error('Release ordering/count mismatch');
const sha=spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).stdout.trim();
const manifest={...plan,format:'crm-frozen-release-v2',source_commit:sha,cli_version:version,units,workspace_generated:true,remote_execution:false,
 dry_run:'PENDING: official db push --dry-run --skip-vault against approved 26-history target; must list precisely these 15, no include-all/roles/seed',
 recovery:'Required separately; generated workspace is not recovery evidence'};
await writeFile(join(target,'release-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({status:'PREPARED_NOT_APPLIED',historical:26,new_units:15,total:41,cli:version,source_commit:sha,workspace:target}));
