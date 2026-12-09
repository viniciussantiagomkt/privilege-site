// Explicit local-only native PostgreSQL harness. No inherited connection settings.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { RELEASE_FILES } from "../scripts/crm-operational-release-plan.mjs";
import { ingressFixtureSQL, runIngressConcurrency } from "./fixtures/crm-ingress-concurrency.mjs";

assert.ok(process.argv.includes("--synthetic-local-only"), "Explicit --synthetic-local-only required");
const bin = process.env.CRM_TEST_PG_BIN || "C:/Program Files/PostgreSQL/17/bin";
const executable = name => join(bin, name + (process.platform === "win32" ? ".exe" : ""));
const directory = mkdtempSync(join(tmpdir(),"crm-ingress-pg-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
const options = { env, windowsHide: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 };
const listener = createServer();
await new Promise(resolve=>listener.listen(0,"127.0.0.1",resolve));
const port = listener.address().port;
await new Promise(resolve=>listener.close(resolve));
const args = ["-X","-qAt","-h","127.0.0.1","-p",String(port),"-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1","-v","VERBOSITY=verbose"];
const execute = sql => execFileSync(executable("psql"),args,{...options,input:sql}).trim();
function connection(sql, ready) {
  let output = "";
  const child = spawn(executable("psql"),args,{env,windowsHide:true,stdio:["pipe","pipe","pipe"]});
  const done = new Promise((resolve,reject)=>{
    child.on("error",reject);
    child.stdout.on("data",chunk=>{output+=chunk; if(output.includes("CRM_RACE_READY"))ready?.();});
    child.stderr.on("data",chunk=>{output+=chunk;});
    child.on("close",code=>resolve({ok:code===0,output}));
  });
  child.stdin.end(sql);
  return done;
}
async function race(first, second) {
  let signal;
  const barrier = new Promise(resolve=>{signal=resolve;});
  const a = connection("begin;set local statement_timeout='10s';"+first+"select 'CRM_RACE_READY';select pg_sleep(0.7);commit;",signal);
  await Promise.race([barrier,a.then(result=>{if(!result.ok)throw Error(result.output);})]);
  const b = connection("begin;set local statement_timeout='10s';"+second+"commit;");
  return Promise.all([a,b]);
}
let started = false;
try {
  execFileSync(executable("initdb"),["-D",join(directory,"data"),"-U","postgres","-A","trust","--encoding=UTF8","--locale=C"],options);
  execFileSync(executable("pg_ctl"),["-D",join(directory,"data"),"-l",join(directory,"postgres.log"),"-w","start","-o",`-h 127.0.0.1 -p ${port}`],{...options,stdio:"ignore"});
  started = true;
  execute(readFileSync("tests/fixtures/crm-schema-20261019.sql","utf8"));
  execute("create role service_role nologin;");
  for(const file of readdirSync("supabase/migrations").filter(n=>n>="20261019"&&n.endsWith(".sql")).sort())
    execute(readFileSync(join("supabase/migrations",file),"utf8"));
  execute(readFileSync("supabase/historical/20261126200403_crm_restricted_preview_capabilities.sql","utf8"));
  for(const file of RELEASE_FILES)execute(readFileSync(join("supabase/proposed",file),"utf8"));
  execute(ingressFixtureSQL);
  const checks = await runIngressConcurrency({execute,race});
  console.log(JSON.stringify({result:"PASS",postgres:execute("show server_version"),checks,retained_directory:directory},null,2));
} finally {
  if(started)execFileSync(executable("pg_ctl"),["-D",join(directory,"data"),"-w","stop","-m","fast"],options);
}
