import type { Campaign } from "./campaigns";

export type IngressRpcName = "crm_bind_meta_leads" | "crm_create_landing_binding" | "crm_list_landing_bindings" | "crm_revoke_landing_binding";
export type IngressRpc = (name: IngressRpcName, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
export type LandingBinding = {
  id: string; campaign_id: number; mode: "configured_owner" | "institutional_unassigned"; follow_up: boolean;
  created_at: string; expires_at: string; revoked_at: string | null;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function callRpc(rpc: IngressRpc, name: IngressRpcName, args: Record<string, unknown>, message: string) {
  try { const result = await rpc(name, args); if (result.error) throw Error(); return result.data; }
  catch { throw Error(message); }
}
export function ingressMode(campaign: Campaign): LandingBinding["mode"] {
  if (campaign.routing === "institutional" && campaign.scope === "company" && campaign.destination_broker_id === null) return "institutional_unassigned";
  if (campaign.routing === "broker" && campaign.destination_broker_id &&
      (campaign.scope === "company" || campaign.destination_broker_id === campaign.owner_id)) return "configured_owner";
  throw Error("Revise o responsável da campanha.");
}
export function canConfigureIngress(campaign: Campaign, userId: string, role: string, operations: boolean) {
  return !!userId && campaign.owner_id === userId && (campaign.scope === "company" ? operations && ["admin", "manager"].includes(role) : ["broker", "corretor"].includes(role));
}
function creatable(campaign: Campaign, channel: "site" | "native_form") {
  if (campaign.status !== "active" || campaign.objective !== "leads" || campaign.entry_channel !== channel ||
      (channel === "native_form" && campaign.platform !== "meta")) throw Error("A campanha não está disponível para este vínculo.");
  return ingressMode(campaign);
}
export function landingOrigin(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.origin !== value || url.username || url.password) throw Error("Origem da landing indisponível.");
  return url.origin;
}
export async function saveMetaIngress(rpc: IngressRpc, campaign: Campaign, input: { pageId: string; formId: string; followUp: boolean; enabled: boolean }) {
  const mode = creatable(campaign, "native_form");
  if (!/^[0-9]{1,30}$/.test(input.pageId) || !/^[0-9]{1,30}$/.test(input.formId)) throw Error("Informe IDs numéricos de página e formulário, com até 30 dígitos.");
  await callRpc(rpc, "crm_bind_meta_leads", { target_campaign: campaign.id, page_id: input.pageId, form_id: input.formId,
    distribution_mode: mode, follow_up: input.followUp, enabled: input.enabled }, "Não foi possível salvar o vínculo Meta.");
}
export async function createBrowserLandingBinding(rpc: IngressRpc, campaign: Campaign, input: { origin: string; days: number; followUp: boolean }, cryptoApi: Crypto = globalThis.crypto) {
  const mode = creatable(campaign, "site"), origin = landingOrigin(input.origin);
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > 90) throw Error("Escolha uma validade entre 1 e 90 dias.");
  if (!cryptoApi?.getRandomValues || !cryptoApi.subtle) throw Error("Use uma conexão segura para criar o link.");
  const token = Array.from(cryptoApi.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
  const digest = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  const failure = "Não foi possível confirmar a criação do link. Atualize a lista antes de tentar novamente.";
  const result = await callRpc(rpc, "crm_create_landing_binding", { target_campaign: campaign.id, capability_hash: hash,
    expires_at: new Date(Date.now() + input.days * 86400000).toISOString(), distribution_mode: mode, follow_up: input.followUp }, failure);
  if (typeof result !== "string" || !uuid.test(result)) throw Error(failure);
  return { bindingId: result, url: `${origin}/captacao/${token}` };
}
export async function listLandingBindings(rpc: IngressRpc, campaignId: number): Promise<LandingBinding[]> {
  const result = await callRpc(rpc, "crm_list_landing_bindings", { target_campaign: campaignId }, "Não foi possível consultar os vínculos.");
  if (!Array.isArray(result) || result.length > 1000) throw Error("Não foi possível consultar os vínculos.");
  const rows = result.map((raw: unknown): LandingBinding => {
    if (!raw || typeof raw !== "object") throw Error("Lista de vínculos indisponível.");
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || !uuid.test(r.id) || r.campaign_id !== campaignId ||
        !["configured_owner", "institutional_unassigned"].includes(String(r.mode)) || typeof r.follow_up !== "boolean" ||
        typeof r.created_at !== "string" || !Number.isFinite(Date.parse(r.created_at)) || typeof r.expires_at !== "string" || !Number.isFinite(Date.parse(r.expires_at)) ||
        !(r.revoked_at === null || typeof r.revoked_at === "string" && Number.isFinite(Date.parse(r.revoked_at)))) throw Error("Lista de vínculos indisponível.");
    return { id: r.id, campaign_id: campaignId, mode: r.mode as LandingBinding["mode"], follow_up: r.follow_up,
      created_at: r.created_at, expires_at: r.expires_at, revoked_at: r.revoked_at as string | null };
  });
  if (new Set(rows.map(r => r.id)).size !== rows.length) throw Error("Lista de vínculos indisponível.");
  return rows;
}
export async function revokeLandingBinding(rpc: IngressRpc, bindingId: string) {
  if (!uuid.test(bindingId)) throw Error("Vínculo inválido.");
  await callRpc(rpc, "crm_revoke_landing_binding", { target_binding: bindingId }, "Não foi possível revogar o vínculo.");
}
