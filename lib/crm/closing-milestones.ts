import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClosingCase } from "./closing-cases";

export const MILESTONE_LABELS = { simulacao: "Simulacao (registro manual)", analise_credito: "Analise de credito externa", itbi: "ITBI", cartorio: "Cartorio", registro_contrato: "Registro do contrato", entrega: "Entrega" } as const;
export const MILESTONE_STATES = { pendente: "Pendente", em_andamento: "Em andamento", bloqueado: "Bloqueado", concluido: "Concluido manualmente" } as const;
export const EXTERNAL_ROLES = { nenhum: "Nenhum", banco: "Banco", cartorio: "Cartorio", prefeitura: "Prefeitura", cliente: "Cliente" } as const;
export const CREDIT_DECISIONS = { nao_informada: "Nao informada", em_analise: "Em analise externa", aprovada_externamente: "Aprovacao externa registrada manualmente", negada_externamente: "Negativa externa registrada manualmente" } as const;
export interface ClosingMilestone {
  case_id: string; stage: keyof typeof MILESTONE_LABELS; position: number;
  status: keyof typeof MILESTONE_STATES; responsible_id: string; external_role: keyof typeof EXTERNAL_ROLES;
  due_at: string; reference: string; decision: keyof typeof CREDIT_DECISIONS; revision: number;
}
export interface MilestonesDetail {
  case: ClosingCase; revision: number; milestones: ClosingMilestone[];
  history: { revision: number; actor_id: string; happened_at: string; snapshot: { case_revision: number; milestones: ClosingMilestone[] } }[];
}
export type MilestoneCommand = { action: "initialize"; case_id: string; revision: number } |
  ({ action: "update"; revision: number } & Pick<ClosingMilestone, "case_id" | "stage" | "status" | "due_at" | "external_role" | "reference" | "decision">);
type Client = Pick<SupabaseClient, "rpc">;
async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(name, args);
  if (error) throw new Error(error.code === "PT409" ? "Conflito de revisao. Atualize o caso antes de continuar." : `Marcos indisponiveis: ${error.message}`);
  if (data === null) throw new Error("Marcos indisponiveis: resposta ausente.");
  return data as T;
}
export const readClosingMilestones = (client: Client, caseId: string) => call<MilestonesDetail>(client, "crm_closing_milestones_read", { p_case: caseId });
export const commandClosingMilestones = (client: Client, payload: MilestoneCommand, requestId: string) =>
  call<{ case_id: string; revision: number }>(client, "crm_closing_milestones_command", { p_request: requestId, p_payload: payload });
