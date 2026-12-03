import type { SupabaseClient } from "@supabase/supabase-js";

export const CLOSING_PHASES = {
  coleta: "Coleta", analise: "Analise", pendencia: "Pendencia",
  aprovado: "Checklist aprovado (manual)", concluido: "Concluido", cancelado: "Cancelado",
} as const;
export const CLOSING_LABELS = {
  identidade: "Identidade", comprovacao: "Comprovacao", imovel: "Imovel", formulario: "Formulario", retorno: "Retorno",
} as const;
export type ClosingPhase = keyof typeof CLOSING_PHASES;
export const CLOSING_NEXT: Record<ClosingPhase, ClosingPhase[]> = {
  coleta: ["analise", "pendencia", "cancelado"], analise: ["coleta", "pendencia", "aprovado", "cancelado"],
  pendencia: ["coleta", "analise", "cancelado"], aprovado: ["pendencia", "concluido", "cancelado"], concluido: [], cancelado: [],
};
export interface ClosingCase {
  id: string; owner_id: string; proposal_id: number; client_id: number; property_id: number;
  kind: "financiamento" | "documentacao"; phase: ClosingPhase; due_at: string;
  revision: number; created_at: string; updated_at: string;
}
export interface ClosingItem {
  id: string; case_id: string; label: keyof typeof CLOSING_LABELS;
  status: "pendente" | "conferido" | "dispensado"; due_at: string; revision: number;
}
export interface ClosingDetail {
  case: ClosingCase; items: ClosingItem[];
  history: { revision: number; actor_id: string; action: string; happened_at: string; snapshot: { case: ClosingCase; items: ClosingItem[] } }[];
}
export type ClosingCommand =
  | { action: "create"; proposal_id: number; kind: ClosingCase["kind"]; due_at: string }
  | { action: "add_item"; case_id: string; revision: number; label: ClosingItem["label"]; due_at: string }
  | { action: "mark_item"; case_id: string; revision: number; item_id: string; item_revision: number; status: ClosingItem["status"]; due_at: string }
  | { action: "phase"; case_id: string; revision: number; phase: ClosingPhase }
  | { action: "deadline"; case_id: string; revision: number; due_at: string };
type Client = Pick<SupabaseClient, "rpc">;
async function rpc<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(name, args);
  if (error) throw new Error(`Acompanhamento indisponivel: ${error.message}`);
  if (data === null) throw new Error("Acompanhamento indisponivel: resposta ausente.");
  return data as T;
}
export const listClosingCases = (client: Client, before?: ClosingCase) => rpc<ClosingCase[]>(client, "crm_closing_list", {
  p_before: before?.created_at ?? null, p_before_id: before?.id ?? null,
});
export const closingDetail = (client: Client, id: string) => rpc<ClosingDetail>(client, "crm_closing_detail", { p_case: id });
export const closingCommand = (client: Client, payload: ClosingCommand, requestId: string) =>
  rpc<{ case_id: string; revision: number }>(client, "crm_closing_command", { p_request: requestId, p_payload: payload });
export const closingFollowups = (client: Client) => rpc<number>(client, "crm_closing_followups", {});
