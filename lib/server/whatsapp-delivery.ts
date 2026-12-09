// Server-only boundary. Do not import into client components.
import { timingSafeEqual } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type Env = Record<string, string | undefined>;
type Sender = { actor: string; alias: string; phoneId: string; token: string };
export type Claim = { id: string; lease: string; owner_id: string; alias: string; phone_id: string; to: string; template: string; language: string; params: string[] };
export type ProviderResult = { state: "sent" | "failed" | "unknown"; providerId: string | null };
export function senders(env: Env): Sender[] {
  try {
    const values: unknown = JSON.parse(env.WHATSAPP_SENDERS_JSON || "[]");
    if (!Array.isArray(values)) return [];
    const result: Sender[] = [];
    for (const s of values) {
      if (!s || typeof s.actor !== "string" || !/^[a-f0-9-]{36}$/i.test(s.actor) ||
        typeof s.alias !== "string" || !/^[a-z0-9_-]{1,64}$/.test(s.alias) ||
        typeof s.phoneId !== "string" || !/^\d{1,30}$/.test(s.phoneId) ||
        typeof s.token !== "string" || !/^[A-Za-z0-9._~+/-]{20,4096}=*$/.test(s.token) ||
        result.some(x => x.actor === s.actor && x.alias === s.alias)) return [];
      result.push({ actor: s.actor, alias: s.alias, phoneId: s.phoneId, token: s.token });
    }
    return result;
  } catch { return []; }
}
export function outboundEnabled(env: Env) {
  return env.WHATSAPP_API_ENABLED === "true" && env.WHATSAPP_OUTBOUND_ENABLED === "true" &&
    env.WHATSAPP_DEPLOYMENT === "production" && env.NODE_ENV === "production" &&
    (!env.VERCEL_ENV || env.VERCEL_ENV === "production") && /^v\d{2}\.0$/.test(env.WHATSAPP_GRAPH_VERSION || "") &&
    senders(env).length > 0;
}
export function workerAuthorized(request: Request, env: Env) {
  const expected = env.WHATSAPP_WORKER_BEARER;
  const actual = request.headers.get("authorization") || "";
  if (!expected || expected.length < 32) return false;
  const supplied = Buffer.from(actual), secret = Buffer.from(`Bearer ${expected}`);
  return supplied.length === secret.length && timingSafeEqual(supplied, secret);
}
// A provider acceptance is NOT a delivery receipt. No retry on HTTP ambiguity.
export async function deliver(claim: Claim, env: Env, fetcher: typeof fetch = fetch): Promise<ProviderResult> {
  const sender = senders(env).find(s => s.actor === claim.owner_id && s.alias === claim.alias && s.phoneId === claim.phone_id);
  if (!outboundEnabled(env) || !sender || !/^[1-9]\d{7,14}$/.test(claim.to) ||
    !/^[a-z0-9_]{1,128}$/.test(claim.template) || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(claim.language) ||
    !Array.isArray(claim.params) || claim.params.length > 20 || claim.params.some(p => typeof p !== "string" || p.length > 500 || /[\x00-\x1f\x7f]/.test(p))) return { state: "failed", providerId: null };
  try {
    const response = await fetcher(`https://graph.facebook.com/${env.WHATSAPP_GRAPH_VERSION}/${sender.phoneId}/messages`, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${sender.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: claim.to, type: "template",
        template: { name: claim.template, language: { code: claim.language },
          ...(claim.params.length ? { components: [{ type: "body", parameters: claim.params.map(text => ({ type: "text", text })) }] } : {}) } }),
    });
    if (!response.ok) return { state: response.status >= 400 && response.status < 500 && response.status !== 408 ? "failed" : "unknown", providerId: null };
    const body = await response.json();
    const id = body?.messages?.[0]?.id;
    if (body?.messaging_product !== "whatsapp" || body?.messages?.length !== 1 || typeof id !== "string" || !/^wamid\.[A-Za-z0-9=+/_-]{1,500}$/.test(id)) return { state: "unknown", providerId: null };
    return { state: "sent", providerId: id };
  } catch { return { state: "unknown", providerId: null }; }
}
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
export async function dispatchWorker(request: Request, env: Env, db: SupabaseClient, fetcher: typeof fetch = fetch) {
  if (!workerAuthorized(request, env)) return reply({ error: "unauthorized" }, 401);
  if (!outboundEnabled(env)) return reply({ blocked: true, error: "outbound_disabled" }, 503);
  try {
  const claim = await db.rpc("crm_whatsapp_claim");
  if (claim.error) return reply({ error: "queue_unavailable" }, 503);
  if (!claim.data) return reply({ processed: 0 });
  const item = claim.data as Claim;
  const allowed = await db.rpc("crm_whatsapp_dispatch_allowed", { p_id: item.id, p_lease: item.lease });
  if (allowed.error) return reply({ error: "authorization_unconfirmed", review_required: true }, 503);
  const result: ProviderResult = allowed.data === true
    ? await deliver(item, env, fetcher)
    : { state: "failed", providerId: null };
  const saved = await db.rpc("crm_whatsapp_result", { p_id: item.id, p_lease: item.lease, p_state: result.state, p_provider_id: result.providerId });
  // An unsaved result leaves a lease that expires to unknown, never pending.
  if (saved.error) return reply({ error: "result_unconfirmed", review_required: true }, 503);
  return reply({ processed: 1, state: result.state });
  } catch { return reply({ error: "worker_result_unconfirmed", review_required: true }, 503); }
}
export async function whatsappHandler(request: Request, env: Env = process.env) {
  if (env.WHATSAPP_API_ENABLED !== "true") return reply({ blocked: true, error: "integration_disabled", pending_count: null }, 503);
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return reply({ blocked: true, error: "not_connected", pending_count: null }, 503);
  if (request.method === "POST" && request.headers.get("x-whatsapp-worker") === "true") {
    if (!workerAuthorized(request, env)) return reply({ error: "unauthorized" }, 401);
    if (!outboundEnabled(env) || !env.SUPABASE_SERVICE_ROLE_KEY) return reply({ blocked: true, error: "outbound_disabled" }, 503);
    return dispatchWorker(request, env, createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } }));
  }
  const bearer = request.headers.get("authorization") || "";
  if (!bearer.startsWith("Bearer ")) return reply({ error: "unauthorized" }, 401);
  const db = createClient(url, key, { global: { headers: { Authorization: bearer } }, auth: { persistSession: false, autoRefreshToken: false } });
  try {
    const user = await db.auth.getUser(bearer.slice(7));
    if (user.error || !user.data.user) return reply({ error: "unauthorized" }, 401);
    if (request.method === "GET") {
      const result = await db.rpc("crm_whatsapp_read");
      if (result.error) return reply({ blocked: true, pending_count: null, error: "queue_unavailable" }, result.error.code === "42501" ? 403 : 503);
      const configured = senders(env).filter(s => s.actor === user.data.user.id);
      const allowed = result.data.senders.filter((s: { alias: string; phone_id: string }) => configured.some(c => c.alias === s.alias && c.phoneId === s.phone_id));
      const connected = outboundEnabled(env) && allowed.length > 0 && !!env.SUPABASE_SERVICE_ROLE_KEY && !!env.WHATSAPP_WORKER_BEARER && env.WHATSAPP_WORKER_BEARER.length >= 32;
      return reply({ ...result.data, senders: allowed.map((s: { alias: string; scope: string; templates: unknown }) => ({ alias: s.alias, scope: s.scope, templates: s.templates })), blocked: !connected, connected });
    }
    if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
    const raw = await request.text();
    if (raw.length > 12000) return reply({ error: "invalid_command" }, 400);
    const body = JSON.parse(raw);
    if (!body || Object.keys(body).some(k => !["request_id", "payload"].includes(k)) || typeof body.request_id !== "string" || !/^[a-f0-9-]{36}$/i.test(body.request_id)) return reply({ error: "invalid_command" }, 400);
    const configured = senders(env).find(s => s.actor === user.data.user.id && s.alias === body.payload?.alias);
    if (!configured) return reply({ error: "sender_not_configured" }, 403);
    const bindings = await db.rpc("crm_whatsapp_read");
    if (bindings.error) return reply({ error: "queue_unavailable" }, bindings.error.code === "42501" ? 403 : 503);
    if (!bindings.data.senders.some((s: { alias: string; phone_id: string }) => s.alias === configured.alias && s.phone_id === configured.phoneId)) return reply({ error: "sender_not_bound" }, 403);
    const result = await db.rpc("crm_whatsapp_command", { p_request: body.request_id, p_payload: body.payload });
    if (result.error) return reply({ error: "command_rejected", code: result.error.code }, result.error.code === "42501" ? 403 : result.error.code === "PT409" ? 409 : 400);
    return reply(result.data);
  } catch { return reply({ error: "request_unconfirmed" }, 503); }
}
