import { createHash, createHmac, timingSafeEqual } from "node:crypto";

type Env = Record<string, string | undefined>;
type Binding = { page: string; form: string; token: string };
const id = (v: unknown): v is string => typeof v === "string" && /^[0-9]{1,30}$/.test(v);
const reply = (status: number, code: string) => Response.json({ status: code }, { status, headers: { "Cache-Control": "no-store" } });
const equal = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
async function bounded(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) throw Error();
  const reader = body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > limit) throw Error(); chunks.push(value); } }
  finally { await reader.cancel(); reader.releaseLock(); }
  return Buffer.concat(chunks);
}

/** Only route.ts supplies process.env. Tests inject a mocked official-provider boundary. */
export async function metaLeadIngress(request: Request, env: Env, fetcher: typeof fetch = fetch): Promise<Response> {
  if (env.META_LEAD_INGRESS_ENABLED !== "true" || env.META_LEAD_EXTERNAL_APPROVED !== "true" ||
      (env.VERCEL_ENV !== "production" && env.META_LEAD_PREVIEW_APPROVED !== "true")) return reply(503, "disabled");
  const secret = env.META_APP_SECRET || "", verify = env.META_WEBHOOK_VERIFY_TOKEN || "";
  if (secret.length < 32 || verify.length < 32) return reply(503, "not_configured");
  if (request.method === "GET") {
    const q = new URL(request.url).searchParams;
    const token = q.get("hub.verify_token") || "", challenge = q.get("hub.challenge") || "";
    if (["hub.mode", "hub.verify_token", "hub.challenge"].some(k => q.getAll(k).length !== 1) ||
        q.get("hub.mode") !== "subscribe" || token.length > 1024 || !equal(token, verify) || !/^[0-9]{1,128}$/.test(challenge)) return reply(403, "forbidden");
    return new Response(challenge, { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  }
  if (request.method !== "POST") return reply(405, "method_not_allowed");
  const signature = request.headers.get("x-hub-signature-256") || "";
  if (!/^sha256=[a-f0-9]{64}$/.test(signature)) return reply(401, "unauthorized");
  let raw: Buffer;
  try { raw = await bounded(request.body, 65536); } catch { return reply(413, "invalid_body"); }
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  if (!equal(signature.slice(7), expected)) return reply(401, "unauthorized");
  let events: { page: string; form: string; lead: string }[];
  let bindings: Binding[];
  try {
    bindings = JSON.parse(env.META_LEAD_BINDINGS_JSON || "null");
    if (!Array.isArray(bindings) || bindings.length < 1 || bindings.length > 100 || bindings.some(b => !id(b.page) || !id(b.form) || typeof b.token !== "string" || !b.token || b.token.length > 4096) || new Set(bindings.map(b => `${b.page}:${b.form}`)).size !== bindings.length) throw Error();
  } catch { return reply(503, "not_configured"); }
  try {
    const p = JSON.parse(raw.toString("utf8")); events = [];
    if (p.object !== "page" || !Array.isArray(p.entry) || !p.entry.length || p.entry.length > 20) throw Error();
    for (const entry of p.entry) {
      if (!id(entry.id) || !Array.isArray(entry.changes) || !entry.changes.length || entry.changes.length > 20) throw Error();
      for (const change of entry.changes) {
        const v = change.value;
        if (change.field !== "leadgen" || !v || !id(v.leadgen_id) || !id(v.form_id) || v.page_id !== entry.id || !bindings.some(b => b.page === entry.id && b.form === v.form_id)) throw Error();
        events.push({ page: entry.id, form: v.form_id, lead: v.leadgen_id });
      }
    }
    if (events.length > 20) throw Error();
  } catch { return reply(400, "invalid_payload"); }
  const version = env.META_GRAPH_VERSION || "";
  const url = env.SUPABASE_URL || "", key = env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!/^v[0-9]{2}\.0$/.test(version) || !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url) || !key) return reply(503, "not_configured");
  try {
    for (const event of events) {
      const binding = bindings.find(b => b.page === event.page && b.form === event.form)!;
      const response = await fetcher(`https://graph.facebook.com/${version}/${event.lead}?fields=id,form_id,field_data`, {
        headers: { Authorization: `Bearer ${binding.token}` }, redirect: "error", signal: AbortSignal.timeout(10000), cache: "no-store",
      });
      if (!response.ok) throw Error();
      const lead = JSON.parse((await bounded(response.body, 32768)).toString("utf8"));
      if (lead.id !== event.lead || lead.form_id !== event.form || !Array.isArray(lead.field_data) || lead.field_data.length > 50) throw Error();
      const field = (name: string) => {
        const values = lead.field_data.filter((f: { name: string }) => f.name === name);
        if (values.length !== 1 || !Array.isArray(values[0].values) || values[0].values.length !== 1 || typeof values[0].values[0] !== "string") throw Error();
        return values[0].values[0] as string;
      };
      const name = field("full_name").trim(), phone = field("phone_number");
      if (name.length < 2 || name.length > 160 || /[\x00-\x1f\x7f]/.test(name) || phone.length > 64) throw Error();
      const result = await fetcher(`${url}/rest/v1/rpc/crm_ingest_meta_lead`, {
        method: "POST", headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ page_id: event.page, form_id: event.form, provider_lead_id: event.lead, contact_name: name, contact_phone: phone }),
        redirect: "error", signal: AbortSignal.timeout(10000), cache: "no-store",
      });
      if (!result.ok) throw Error();
      await result.body?.cancel();
    }
    return reply(200, "accepted");
  } catch { return reply(503, "temporarily_unavailable"); }
}
