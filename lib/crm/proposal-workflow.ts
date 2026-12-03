export const PROPOSAL_STATUSES = ["rascunho", "enviada", "em_negociacao", "aceita", "recusada", "cancelada"] as const;
export const NEGOTIATION_STATUSES = ["aberta", "em_andamento", "ganha", "perdida"] as const;
export type WorkflowKind = "proposal" | "negotiation";
export interface WorkflowProposal {
  id: number; broker_id: string; client_id: number | null; property_id: number | null;
  value: number | string | null; status: string; workflow_terms: string;
  workflow_revision: number; workflow_archived_at: string | null;
}
export interface WorkflowNegotiation {
  id: number; proposal_id: number; notes: string | null; status: string;
  workflow_revision: number; workflow_archived_at: string | null;
}
export interface WorkflowEvent {
  id: number; proposal_id: number; negotiation_id: number | null; revision: number;
  operation: string; before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown>; created_at: string;
}
export interface WorkflowSnapshot {
  owner_id: string;
  proposals: WorkflowProposal[]; negotiations: WorkflowNegotiation[];
  clients: { id: number; name: string }[];
  properties: { id: number; title: string; property_code: string | null }[];
  events: WorkflowEvent[];
  tasks: { id: number; proposal_id: number; title: string; status: string; due_at: string }[];
  preference: { enabled: boolean; days: number };
  coverage: Record<"proposals" | "negotiations" | "clients" | "properties" | "events" | "tasks", { loaded: number; total: number; truncated: boolean }>;
}
export interface WorkflowTransport {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<{
    data: unknown; error: { code?: string; message: string } | null;
  }>;
}
export class ProposalWorkflowError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = "ProposalWorkflowError"; }
}
export async function workflowRpc<T>(client: WorkflowTransport, name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(name, args);
  if (error) {
    const message = error.code === "PT409" ? "Este registro foi alterado ou a requisicao foi reutilizada. Recarregue antes de continuar."
      : error.code === "42501" ? "Registro ou acao fora da sua carteira."
      : ["PGRST202", "42883"].includes(error.code || "") ? "Workflow indisponivel neste ambiente. Nenhuma alteracao foi feita."
      : error.message;
    throw new ProposalWorkflowError(error.code || "NETWORK", message);
  }
  if (data === null || data === undefined) throw new ProposalWorkflowError("EMPTY", "O servidor nao confirmou a operacao.");
  return data as T;
}
export async function loadProposalWorkflow(client: WorkflowTransport, intent?: { proposalId?: number; negotiationId?: number }): Promise<WorkflowSnapshot> {
  const data = await workflowRpc<WorkflowSnapshot>(client, "crm_proposal_workflow_load", {
    p_proposal_id: intent?.proposalId ?? null, p_negotiation_id: intent?.negotiationId ?? null,
  });
  if (!data.owner_id || ![data.proposals, data.negotiations, data.clients, data.properties, data.events, data.tasks].every(Array.isArray)
    || typeof data.preference?.enabled !== "boolean" || !Number.isInteger(data.preference.days)
    || !["proposals", "negotiations", "clients", "properties", "events", "tasks"].every(key => {
      const coverage = data.coverage?.[key as keyof WorkflowSnapshot["coverage"]];
      return coverage && Number.isSafeInteger(coverage.loaded) && Number.isSafeInteger(coverage.total) && coverage.loaded >= 0 && coverage.loaded <= coverage.total && coverage.truncated === (coverage.loaded < coverage.total);
    })) {
    throw new ProposalWorkflowError("SCHEMA", "Resposta do workflow incompativel. Edicao bloqueada.");
  }
  return data;
}
export function proposalBudget(value: string): string {
  if (!/^[0-9]{1,12}(\.[0-9]{1,2})?$/.test(value) || Number(value) <= 0) {
    throw new Error("Informe um valor positivo com ate duas casas decimais.");
  }
  return value;
}
// Retain the request ID after transport failure, but never reuse it for new content.
export function workflowRequest(previous: { body: string; id: string } | null, body: unknown) {
  const fingerprint = JSON.stringify(body);
  return previous?.body === fingerprint ? previous : { body: fingerprint, id: crypto.randomUUID() };
}
export function saveProposalWorkflow(client: WorkflowTransport, kind: WorkflowKind, id: number | null, revision: number, requestId: string, payload: Record<string, unknown>) {
  return workflowRpc<WorkflowProposal | WorkflowNegotiation>(client, kind === "proposal" ? "crm_save_proposal" : "crm_save_negotiation", {
    p_id: id, p_expected_revision: revision, p_request_id: requestId, p_payload: payload,
  });
}
export function statusProposalWorkflow(client: WorkflowTransport, kind: WorkflowKind, id: number, revision: number, requestId: string, status: string) {
  return workflowRpc<WorkflowProposal | WorkflowNegotiation>(client, "crm_proposal_workflow_status", {
    p_kind: kind, p_id: id, p_expected_revision: revision, p_request_id: requestId, p_status: status,
  });
}
