export interface ChainTransport {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
}
export interface CommercialLink {
  proposal_id: number; lead_id: number | null; sale_id: number | null; negotiation_id: number | null;
  revision: number; proposal_revision: number; sale_revision: number | null; negotiation_revision: number | null;
}
export interface ChainSnapshot {
  owner_id: string;
  proposals: { id: number; client_id: number; property_id: number; status: string; workflow_revision: number; workflow_archived_at: string | null }[];
  leads: { id: number; name: string }[];
  sales: { id: number; client_id: number; property_id: number; revision: number; value: string | number }[];
  negotiations: { id: number; proposal_id: number; workflow_revision: number; workflow_archived_at: string | null }[];
  chain: CommercialLink | null;
  events: { id: number; revision: number; action: string; reason: string; created_at: string; before_data: CommercialLink | null; after_data: CommercialLink }[];
  coverage: Record<string, { loaded: number; total: number; truncated: boolean }>;
  financial: { confirmed_linked_sales: number; cost_status: "missing"; roi: null };
}
export interface ChainCommand {
  action: "link" | "unlink"; proposal_id: number; expected_revision: number; proposal_revision: number; reason: string;
  lead_id?: number | null; sale_id?: number | null; negotiation_id?: number | null;
  sale_revision?: number | null; negotiation_revision?: number | null;
}
export class CommercialChainError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = "CommercialChainError"; }
}
async function rpc<T>(client: ChainTransport, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(name, args);
  if (error) throw new CommercialChainError(error.code || "NETWORK", error.code === "PT409"
    ? `Conflito comercial (${error.message}). Recarregue os registros.` : error.code === "42501"
      ? "Registro ou acao fora da sua carteira." : ["PGRST202", "42883"].includes(error.code || "")
        ? "Cadeia comercial indisponivel neste ambiente." : error.message);
  if (data == null) throw new CommercialChainError("EMPTY", "Operacao sem confirmacao do servidor.");
  return data as T;
}
export async function loadCommercialChain(client: ChainTransport, proposalId: number | null = null): Promise<ChainSnapshot> {
  const data = await rpc<ChainSnapshot>(client, "crm_commercial_chain_load", { p_proposal_id: proposalId });
  if (!data.owner_id || !["proposals", "leads", "sales", "negotiations", "events"].every(key => {
    const rows = data[key as "leads"];
    const c = data.coverage?.[key];
    return Array.isArray(rows) && c && c.loaded === rows.length && Number.isSafeInteger(c.total)
      && c.total >= c.loaded && c.truncated === (c.total > c.loaded);
  }) || !Number.isSafeInteger(data.financial?.confirmed_linked_sales) || data.financial.confirmed_linked_sales < 0
    || data.financial.cost_status !== "missing" || data.financial.roi !== null) {
    throw new CommercialChainError("SCHEMA", "Resposta incompativel. Operacoes bloqueadas.");
  }
  return data;
}
export function commandCommercialChain(client: ChainTransport, requestId: string, payload: ChainCommand) {
  return rpc<CommercialLink>(client, "crm_commercial_chain_command", { p_request_id: requestId, p_payload: payload });
}
export function chainRequest(previous: { body: string; id: string } | null, payload: ChainCommand) {
  const body = JSON.stringify(payload);
  return previous?.body === body ? previous : { body, id: crypto.randomUUID() };
}
