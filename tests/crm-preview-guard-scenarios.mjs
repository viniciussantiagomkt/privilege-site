import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// PGlite has no Supautils hook. Adapt ONLY its registered settings catalog and
// Storage ownership predicate to exercise the actual guard's branching/parsing.
// This does not certify hosted CREATE POLICY or create a remote identity.
export async function runPreviewGuardScenarios({ db, check }) {
  const sql=readFileSync("supabase/proposed/20261126200403_crm_restricted_preview_capabilities.sql","utf8");
  const guard=sql.match(/do \$\$[\s\S]*?end \$\$;/)[0];
  const native=guard.replaceAll("from pg_settings","from guard_settings_fixture");
  const delegated=native.replace(/pg_has_role\(current_user,c.relowner,'USAGE'\) or\s*\(select rolsuper from pg_roles where rolname=current_user\)/,"false");
  assert.notEqual(delegated,native);
  await db.exec("begin;create temporary table guard_settings_fixture(name text,context text,vartype text,pending_restart boolean,setting text);grant select on guard_settings_fixture to authenticated");
  try {
    const current=(await db.query("select current_user name")).rows[0].name;
    const valid=JSON.stringify({[current]:["storage.objects"]});
    const cases=[
      {name:"native owner works with delegation absent",native:true,pass:true},
      {name:"valid registered delegation permits Storage policy authorization",setting:valid,pass:true},
      {name:"missing delegation denied",pass:false},
      {name:"wrong executor denied",setting:JSON.stringify({other_role:["storage.objects"]})},
      {name:"wrong table denied",setting:JSON.stringify({[current]:["storage.buckets"]})},
      {name:"unqualified table denied",setting:JSON.stringify({[current]:["objects"]})},
      {name:"string instead of array denied",setting:JSON.stringify({[current]:"storage.objects"})},
      {name:"mixed array denied",setting:JSON.stringify({[current]:["storage.objects",1]})},
      {name:"invalid JSON denied",setting:"{invalid"},
      {name:"top-level array denied",setting:"[]"},
      {name:"user-controlled setting cannot authorize",setting:valid,context:"user"},
      {name:"pending restart not accepted",setting:valid,pending:true},
      {name:"Storage delegation does not authorize public DDL",setting:JSON.stringify({authenticated:["storage.objects"]}),role:"authenticated",message:/Independent authorization/},
    ];
    for(const item of cases) await check("guard adapter: "+item.name,async()=>{
      await db.exec("savepoint guard_case");
      try {
        await db.exec("delete from guard_settings_fixture");
        if(item.setting!==undefined) await db.query("insert into guard_settings_fixture values('supautils.policy_grants',$1,'string',$2,$3)",[item.context||"sighup",!!item.pending,item.setting]);
        if(item.role) await db.exec("set local role authenticated");
        if(item.pass) await db.exec(item.native?native:delegated);
        else await assert.rejects(db.exec(delegated),e=>e.code==="42501"&&(!item.message||item.message.test(e.message)));
      } finally { await db.exec("rollback to savepoint guard_case;release savepoint guard_case"); }
    });
  } finally { await db.exec("rollback"); }
}
