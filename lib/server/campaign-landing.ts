import { createHash, randomBytes } from "node:crypto";
import { normalizeClientPhone } from "@/lib/crm/quick-service";

type Env = Record<string, string | undefined>;
export type LandingMetadata = { subject: "general" | "development" | "property"; title: string };
export type LandingView = { status: "ready"; metadata: LandingMetadata; siteKey: string; contextPrefix: string } | { status: "disabled" | "unavailable" };
const tokenPattern = /^[a-f0-9]{64}$/;
const actionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const utmFields = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]);
export const landingTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
export function landingEnabled(env: Env) {
  return env.CAMPAIGN_LANDING_ENABLED === "true" && env.CAMPAIGN_LANDING_EXTERNAL_APPROVED === "true" &&
    (env.VERCEL_ENV === "production" || env.CAMPAIGN_LANDING_PREVIEW_APPROVED === "true");
}
function config(env: Env) {
  const origin = new URL(env.CAMPAIGN_LANDING_ORIGIN || "");
  const url = env.SUPABASE_URL || "";
  if (origin.protocol !== "https:" || origin.origin !== env.CAMPAIGN_LANDING_ORIGIN || origin.username || origin.password ||
      !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url)) throw Error();
  return { origin, url };
}
const responseHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };
const reply = (status: number, code: string) => Response.json({ status: code }, { status, headers: responseHeaders });
async function boundedJson(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) throw Error();
  const reader = body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      total += value.length; if (total > limit) throw Error(); chunks.push(value);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}
function metadata(value: unknown): LandingMetadata | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Record<string, unknown>;
  if (!["general", "development", "property"].includes(String(p.subject)) || typeof p.title !== "string" ||
      !p.title.trim() || p.title.length > 160 || /[\x00-\x1f\x7f]/.test(p.title)) throw Error();
  return { subject: p.subject as LandingMetadata["subject"], title: p.title };
}
async function readMetadata(hash: string, env: Env, fetcher: typeof fetch) {
  const { url } = config(env); const key = env.SUPABASE_ANON_KEY;
  if (!key) throw Error();
  const r = await fetcher(`${url}/rest/v1/rpc/crm_read_campaign_landing`, {
    method: "POST", headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ capability_hash: hash }), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw Error();
  return metadata(await boundedJson(r.body, 4096));
}
export async function loadCampaignLanding(token: string, env: Env, fetcher: typeof fetch = fetch): Promise<LandingView> {
  if (!landingEnabled(env)) return { status: "disabled" };
  if (!tokenPattern.test(token)) return { status: "unavailable" };
  try {
    const siteKey = env.CAMPAIGN_TURNSTILE_SITE_KEY;
    if (!siteKey || !/^[a-zA-Z0-9_-]{3,100}$/.test(siteKey)) throw Error();
    const hash = landingTokenHash(token), value = await readMetadata(hash, env, fetcher);
    return value ? { status: "ready", metadata: value, siteKey, contextPrefix: hash.slice(0, 32) } : { status: "unavailable" };
  } catch { return { status: "unavailable" }; }
}

/** Parent supplies the owner's authenticated RPC client, never a service client. Token returned once. */
export async function createLandingCapability(
  rpc: (name: "crm_create_landing_binding", args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
  input: { campaignId: number; expiresAt: string; mode: "configured_owner" | "institutional_unassigned"; followUp: boolean },
) {
  const token = randomBytes(32).toString("hex");
  const result = await rpc("crm_create_landing_binding", { target_campaign: input.campaignId, capability_hash: landingTokenHash(token),
    expires_at: input.expiresAt, distribution_mode: input.mode, follow_up: input.followUp });
  if (result.error || typeof result.data !== "string" || !/^[0-9a-f-]{36}$/.test(result.data)) throw Error("Não foi possível criar o link.");
  return { bindingId: result.data, token, path: `/captacao/${token}` };
}

export async function captureCampaignLanding(request: Request, env: Env, fetcher: typeof fetch = fetch): Promise<Response> {
  if (!landingEnabled(env)) return reply(503, "disabled");
  if (request.method !== "POST") return reply(405, "method_not_allowed");
  let settings: ReturnType<typeof config>;
  try {
    settings = config(env);
    if (!env.CAMPAIGN_TURNSTILE_SECRET_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) throw Error();
  } catch { return reply(503, "not_configured"); }
  // Do not derive the trusted origin from Host or forwarded headers.
  if (request.headers.get("origin") !== settings.origin.origin || new URL(request.url).origin !== settings.origin.origin ||
      request.headers.get("sec-fetch-site") !== "same-origin") return reply(403, "forbidden");
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("content-type") || "") ||
      (request.headers.get("content-encoding") || "identity") !== "identity") return reply(415, "invalid_content_type");
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > 8192)) return reply(413, "invalid_body");
  let p: { token: string; action_id: string; name: string; phone: string; consent: true; turnstile: string; attribution: Record<string, string> };
  try {
    const value = await boundedJson(request.body, 8192);
    if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).some(k => !["token", "action_id", "name", "phone", "consent", "turnstile", "attribution"].includes(k))) throw Error();
    if (typeof value.token !== "string" || !tokenPattern.test(value.token) || typeof value.action_id !== "string" || !actionPattern.test(value.action_id) ||
        typeof value.name !== "string" || value.name.trim().length < 2 || value.name.trim().length > 160 || /[\x00-\x1f\x7f]/.test(value.name) ||
        typeof value.phone !== "string" || value.phone.length > 64 || value.consent !== true || typeof value.turnstile !== "string" ||
        !value.turnstile || value.turnstile.length > 2048 || /\s/.test(value.turnstile) ||
        !value.attribution || Array.isArray(value.attribution) || typeof value.attribution !== "object") throw Error();
    const attribution: Record<string, string> = {};
    for (const [k, v] of Object.entries(value.attribution)) {
      if (!utmFields.has(k) || typeof v !== "string" || v.length > 160 || /[\x00-\x1f\x7f]/.test(v)) throw Error();
      if (v.trim()) attribution[k] = v.trim();
    }
    p = { ...value, name: value.name.trim(), phone: normalizeClientPhone(value.phone), attribution };
  } catch { return reply(400, "invalid_request"); }
  try {
    const hash = landingTokenHash(p.token);
    if (!await readMetadata(hash, env, fetcher)) return reply(404, "unavailable");
    const verified = await fetcher("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret: env.CAMPAIGN_TURNSTILE_SECRET_KEY!, response: p.turnstile }),
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
    });
    if (!verified.ok) throw Error();
    const proof = await boundedJson(verified.body, 8192);
    const age = Date.now() - Date.parse(proof.challenge_ts);
    if (proof.success !== true || proof.hostname !== settings.origin.hostname || proof.action !== "campaign_capture" ||
        proof.cdata !== `${hash.slice(0, 32)}_${p.action_id}` || !Number.isFinite(age) || age < -30000 || age > 300000) return reply(403, "verification_failed");
    const key = env.SUPABASE_SERVICE_ROLE_KEY!;
    const result = await fetcher(`${settings.url}/rest/v1/rpc/crm_capture_landing_lead`, {
      method: "POST", headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ capability_hash: hash, action_id: p.action_id, contact_name: p.name, contact_phone: p.phone,
        attribution: p.attribution, consent: p.consent, proof_hash: landingTokenHash(p.turnstile) }),
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
    });
    if (!result.ok) { await result.body?.cancel(); return reply(409, "capture_unavailable"); }
    await result.body?.cancel();
    // Never expose CRM IDs, collisions, routing, contact existence or replay details.
    return reply(200, "accepted");
  } catch { return reply(503, "temporarily_unavailable"); }
}
