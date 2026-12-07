// Synthetic loopback adapter only. Never imported by the Next application.
import { PGlite } from "@electric-sql/pglite";
import { readFile, readdir, mkdir } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const qid = name => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw Error("Invalid local SQL identifier");
  return `"${name}"`;
};
const tables = new Set(["brokers", "clients", "properties", "leads", "tasks", "visits", "proposals", "negotiations", "sales", "notifications", "crm_contact_links", "crm_campaigns", "crm_lead_attributions", "crm_event_log"]);
for (const table of ["developers", "developments", "development_units", "marketing_assets", "asset_versions", "asset_relations", "marketing_collections", "marketing_collection_items", "marketing_favorites", "marketing_shares", "marketing_share_events", "asset_imports", "crm_automation_preferences", "lead_transfer_requests", "lead_activities", "lead_assignments"]) tables.add(table);
const proposals = ["crm_partnerships_v1.sql", "crm_closing_cases_v1.sql", "crm_sale_commissions_v1.sql", "crm_proposal_workflow_v1.sql", "crm_sale_commissions_partnership_bridge_v1.sql", "crm_commercial_module_links_v1.sql", "crm_closing_milestones_v1.sql", "crm_commercial_chain_v1.sql", "crm_visit_outcomes_v1.sql", "crm_housing_simulations_v1.sql", "crm_campaign_financials_v1.sql", "crm_meta_lead_ingress_v1.sql", "crm_whatsapp_delivery_v1.sql", "crm_landing_capture_v1.sql"];
const readSql = async name => (await readFile(name, "utf8")).replace(/\r\n/g, "\n");

export async function createLocalCommerce({ storageDir, data, profiles, memory = false, proposedFiles = proposals }) {
  if (!memory) {
    const root = path.resolve(process.env.LOCALAPPDATA || "", "PrivilegeCRM-Operations");
    const relative = path.relative(root, path.resolve(storageDir || "."));
    if (!process.env.LOCALAPPDATA || !path.isAbsolute(storageDir || "") || !relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
      throw Error("Persistent synthetic database must remain under the private local operations directory");
    storageDir = path.resolve(storageDir);
  }
  if (!memory) await mkdir(storageDir, { recursive: true });
  const baseFiles = (await readdir("supabase/migrations")).filter(name => name >= "20261019").sort();
  const scripts = [{ name: "tests/fixtures/crm-schema-20261019.sql", text: await readSql("tests/fixtures/crm-schema-20261019.sql") }];
  for (const file of baseFiles) scripts.push({ name: file, text: await readSql(path.join("supabase/migrations", file)) });
  for (const file of proposedFiles) scripts.push({ name: file, text: await readSql(path.join("supabase/proposed", file)) });
  const fingerprint = createHash("sha256").update(JSON.stringify(scripts)).digest("hex");
  const db = new PGlite(memory ? undefined : storageDir);
  try {
    const initialized = (await db.query("select to_regclass('public.crm_local_manifest') is not null as ready")).rows[0].ready;
    if (initialized) {
      const row = (await db.query("select fingerprint from public.crm_local_manifest where version=1")).rows[0];
      if (row?.fingerprint !== fingerprint) throw Error("Local schema differs. Preserve this database and select a NEW isolated local directory; no automatic reset or migration.");
    } else {
      await db.exec("begin");
      try {
        await db.exec(scripts[0].text);
        await db.exec("create role service_role nologin; create table public.crm_local_manifest(version integer primary key,fingerprint text not null);");
        for (const script of scripts.slice(1).filter(s => !proposedFiles.includes(s.name))) await db.exec(script.text);
        await db.exec("insert into public.organizations(id,name) values('00000000-0000-4000-8000-000000000001','Synthetic local workspace')");
        for (const profile of profiles) {
          await db.query("insert into auth.users(id,email) values($1,$2)", [profile.id, `${profile.alias}@example.invalid`]);
          await db.query("insert into public.user_roles(id,role) values($1,$2)", [profile.id, profile.role]);
        }
        // Keep only actual columns from the historical fixture; never fabricate remote data.
        for (const table of ["brokers", "clients", "properties", "leads", "tasks", "visits", "proposals", "negotiations", "sales", "crm_contact_links"]) {
          const columns = new Set((await db.query("select column_name from information_schema.columns where table_schema='public' and table_name=$1", [table])).rows.map(r => r.column_name));
          for (const row of data[table] || []) {
            const source = table === "properties" && row.id === 1 ? { ...row, workflow_status: "publicado", publish_on_site: false } : row;
            const keys = Object.keys(source).filter(key => columns.has(key) && !(table === "properties" && key === "property_code"));
            const values = keys.map(key => source[key] && typeof source[key] === "object" && !Array.isArray(source[key]) ? JSON.stringify(source[key]) : source[key]);
            await db.query(`insert into public.${qid(table)} (${keys.map(qid).join(",")}) overriding system value values (${values.map((_, i) => `$${i + 1}`).join(",")})`, values);
          }
          if (columns.has("id") && table !== "brokers") {
            await db.query("select setval(pg_get_serial_sequence($1,'id'), greatest(coalesce((select max(id) from public." + qid(table) + "),0)+1,1),false)", [`public.${table}`]);
          }
        }
        for (const script of scripts.filter(s => proposedFiles.includes(s.name))) await db.exec(script.text);
        await db.query("insert into public.crm_local_manifest values(1,$1)", [fingerprint]);
        await db.exec("commit");
      } catch (error) { await db.exec("rollback"); throw error; }
    }
    const rpcRows = (await db.query(`select p.proname name,p.proretset as multiple,t.typname as return_type,
      coalesce((select jsonb_agg(jsonb_build_object('name',p.proargnames[a.ord],'type',format_type(a.oid,null)) order by a.ord)
       from unnest(p.proargtypes::oid[]) with ordinality a(oid,ord)), '[]'::jsonb) args
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_type t on t.oid=p.prorettype
      where n.nspname='public' and (p.proname ~ '^crm_(partnership|closing|sale_commission|proposal|negotiation|deal_|commercial_chain_|housing_)' or p.proname ~ '^crm_visit_outcome_(list|detail|record)$'
      or p.proname in ('current_user_role','crm_unread_notification_count','crm_read_notification','crm_eligible_brokers',
       'crm_save_quick_client','crm_client_timeline','crm_record_client_contact','crm_management_metrics',
       'crm_save_campaign','crm_capture_campaign_lead','crm_record_contact','crm_save_proposal','crm_save_negotiation',
       'crm_sale_review_queue','crm_review_sale','crm_confirm_presentation_share',
       'crm_assign_lead','crm_request_lead_transfer','crm_accept_lead_transfer','crm_transfer_candidates',
       'crm_archive_lead','crm_archive_client','crm_restore_lead','crm_restore_client',
       'crm_campaign_financial_report','crm_whatsapp_read','crm_whatsapp_command',
       'crm_bind_meta_leads','crm_create_landing_binding','crm_revoke_landing_binding','crm_list_landing_bindings'))`)).rows;
    const rpcs = new Map();
    for (const row of rpcRows) {
      if (rpcs.has(row.name)) throw Error("Overloaded local RPC requires an explicit adapter");
      rpcs.set(row.name, row);
    }
    let pending = Promise.resolve();
    const actor = (profile, fn) => {
      const work = pending.then(async () => {
        if (!profiles.some(p => p.id === profile?.id && p.role === profile?.role)) throw Object.assign(Error("Local session required"), { code: "42501" });
        await db.exec("begin; set local role authenticated");
        try {
          await db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)", [profile.id, JSON.stringify({ sub: profile.id, role: "authenticated" })]);
          const result = await fn();
          await db.exec("commit");
          return result;
        } catch (error) { await db.exec("rollback"); throw error; }
      });
      pending = work.catch(() => {});
      return work;
    };
    return {
      fingerprint,
      supports: rpc => rpcs.has(rpc),
      hasTable: table => tables.has(table),
      async publicRpc(name, input) {
        if (name !== "crm_housing_public" || !rpcs.has(name)) throw Object.assign(Error("Public RPC unavailable"), { code: "PGRST202" });
        if (!input || Object.keys(input).length !== 1 || typeof input.p_token !== "string" || !/^[a-f0-9]{64}$/.test(input.p_token)) throw Object.assign(Error("Presentation unavailable"), { code: "42501" });
        const work = pending.then(async () => {
          await db.exec("begin; set local role anon");
          try {
            await db.query("select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claims','{}',true)");
            const value = (await db.query("select public.crm_housing_public($1) value", [input.p_token])).rows[0].value;
            await db.exec("commit"); return value;
          } catch (error) { await db.exec("rollback"); throw error; }
        });
        pending = work.catch(() => {});
        return work;
      },
      async rpc(profile, name, input) {
        const definition = rpcs.get(name);
        if (!definition) throw Object.assign(Error("RPC unavailable"), { code: "PGRST202" });
        if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k => !definition.args.some(a => a.name === k))) throw Object.assign(Error("Invalid RPC parameters"), { code: "22023" });
        const args = definition.args.filter(a => Object.hasOwn(input, a.name));
        const values = args.map(a => a.type === "jsonb" ? JSON.stringify(input[a.name]) : input[a.name]);
        const named = args.map((a, i) => {
          if (!/^(uuid|text|integer|bigint|boolean|jsonb|numeric|date|timestamp with time zone)(\[\])?$/.test(a.type)) throw Error("Unapproved local RPC type");
          return `${qid(a.name)} => $${i + 1}::${a.type}`;
        });
        return actor(profile, async () => {
          const result = await db.query(`select * from public.${qid(name)}(${named.join(",")})`, values);
          if (definition.multiple) return result.rows;
          if (!result.rows.length || definition.return_type === "void") return null;
          return Object.keys(result.rows[0]).length === 1 ? Object.values(result.rows[0])[0] : result.rows[0];
        });
      },
      async rest(profile, table, method, url, body, options = {}) {
        if (!tables.has(table)) throw Error("Table unavailable");
        return actor(profile, async () => {
          const values = [], clauses = [];
          const columns = new Set((await db.query("select column_name from information_schema.columns where table_schema='public' and table_name=$1", [table])).rows.map(r => r.column_name));
          for (const [column, condition] of url.searchParams) {
            if (["select", "order", "limit", "offset", "on_conflict"].includes(column)) continue;
            if (!columns.has(column)) throw Object.assign(Error("Unknown filter"), { code: "22023" });
            if (condition === "is.null") clauses.push(`${qid(column)} is null`);
            else {
              const match = /^(eq|like)\.(.*)$/s.exec(condition);
              if (!match) throw Object.assign(Error("Unsupported local filter"), { code: "22023" });
              values.push(match[2]); clauses.push(`${qid(column)} ${match[1] === "eq" ? "=" : "like"} $${values.length}`);
            }
          }
          const where = clauses.length ? " where " + clauses.join(" and ") : "";
          if (["GET", "HEAD"].includes(method)) {
            const integer = (name, fallback, max) => {
              const raw = url.searchParams.get(name);
              if (raw === null) return fallback;
              if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) > max) throw Object.assign(Error("Invalid local pagination"), { code: "22023" });
              return Number(raw);
            };
            // Workspace asks for 501 to detect portfolios exceeding its visible bound.
            const limit = integer("limit", 500, 501), offset = integer("offset", 0, 1000000);
            const selection = url.searchParams.get("select") || "*";
            const projection = selection === "*" ? "*" : selection.split(",").map(column => {
              if (!columns.has(column)) throw Object.assign(Error("Unsupported local projection"), { code: "22023" });
              return qid(column);
            }).join(",");
            const ordering = (url.searchParams.get("order") || (columns.has("id") ? "id.asc" : "owner_id.asc")).split(",").map(term => {
              const match = /^([a-z_][a-z0-9_]*)(?:\.(asc|desc))?(?:\.(nullsfirst|nullslast))?$/.exec(term);
              if (!match || !columns.has(match[1])) throw Object.assign(Error("Unsupported local order"), { code: "22023" });
              return `${qid(match[1])} ${match[2] || "asc"}${match[3] ? ` nulls ${match[3] === "nullsfirst" ? "first" : "last"}` : ""}`;
            }).join(",");
            const total = Number((await db.query(`select count(*) as total from public.${qid(table)}${where}`, values)).rows[0].total);
            const rows = (await db.query(`select ${projection} from public.${qid(table)}${where} order by ${ordering} limit ${limit} offset ${offset}`, values)).rows;
            Object.defineProperties(rows, { totalCount: { value: total }, offset: { value: offset } });
            return rows;
          }
          if (!["POST", "PATCH"].includes(method) || !body || Array.isArray(body) || typeof body !== "object") throw Object.assign(Error("Unsupported local operation"), { code: "42501" });
          const keys = Object.keys(body);
          if (!keys.length || keys.some(k => !columns.has(k) || ["id", "created_at"].includes(k))) throw Object.assign(Error("Invalid write fields"), { code: "22023" });
          if (method === "PATCH" && !/^eq\.[1-9]\d*$/.test(url.searchParams.get("id") || "")) throw Object.assign(Error("Exact target required"), { code: "42501" });
          const params = keys.map(k => body[k] && typeof body[k] === "object" && !Array.isArray(body[k]) ? JSON.stringify(body[k]) : body[k]);
          if (method === "POST" && table === "crm_automation_preferences" && options.mergeDuplicates) {
            if (body.owner_id !== profile.id || keys.some(k => !["owner_id", "share_followup", "followup_days", "updated_at"].includes(k))) throw Object.assign(Error("Own automation preference required"), { code: "42501" });
            return (await db.query(`insert into public.crm_automation_preferences (${keys.map(qid).join(",")}) values (${params.map((_, i) => `$${i + 1}`).join(",")}) on conflict(owner_id) do update set ${keys.filter(k => k !== "owner_id").map(k => `${qid(k)}=excluded.${qid(k)}`).join(",")} returning *`, params)).rows;
          }
          if (method === "PATCH") {
            const shifted = where.replace(/\$(\d+)/g, (_, n) => `$${Number(n) + params.length}`);
            return (await db.query(`update public.${qid(table)} set ${keys.map((k, i) => `${qid(k)}=$${i + 1}`).join(",")}${shifted} returning *`, [...params, ...values])).rows;
          }
          const conflict = url.searchParams.get("on_conflict");
          if (conflict && conflict !== "quick_action_id") throw Object.assign(Error("Unsupported conflict target"), { code: "22023" });
          return (await db.query(`insert into public.${qid(table)} (${keys.map(qid).join(",")}) values (${params.map((_, i) => `$${i + 1}`).join(",")})${conflict ? " on conflict(quick_action_id) do nothing" : ""} returning *`, params)).rows;
        });
      },
      async close() { await pending; await db.close(); },
    };
  } catch (error) { await db.close(); throw error; }
}
