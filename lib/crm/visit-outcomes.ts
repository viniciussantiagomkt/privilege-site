import { supabase } from "@/lib/supabase";

export type VisitOutcome = "confirmed" | "completed" | "cancelled" | "absent" | "rescheduled";
export interface VisitOutcomePayload {
  client_id: number; property_id: number; outcome: VisitOutcome;
  result: string; reason: string; scheduled_at: string; occurred_at: string | null;
  followup_due_at: string | null; followup_title: string | null;
}
export interface OutcomeVisit {
  id: number; client_id: number; property_id: number; scheduled_at: string;
  status: string; outcome_revision: number; outcome_payload?: VisitOutcomePayload | null;
  client_name?: string; property_title?: string;
}
export interface OutcomeEvent {
  id: number; revision: number; actor_id: string | null; created_at: string;
  before_data: OutcomeVisit; after_data: OutcomeVisit;
  followup: { id: number; title: string; due_at: string; status: string } | null;
}
export interface OutcomeDetail { visit: OutcomeVisit; events: OutcomeEvent[] }
export interface OutcomeResult { visit_id: number; revision: number; event_id: number | null; task_id: number | null; changed: boolean }
export async function visitOutcomeRpc<T>(name: "crm_visit_outcome_list" | "crm_visit_outcome_detail" | "crm_visit_outcome_record", args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    if (error.code === "PT409") throw new Error("A visita ou o horario mudou. Atualize e revise os dados.");
    if (error.code === "42501") throw new Error("Visita indisponivel na sua carteira.");
    if (["PGRST202", "42883", "42P01"].includes(error.code)) throw new Error("Resultados de visitas indisponiveis: estrutura ainda nao instalada.");
    throw new Error(error.message);
  }
  if (data === null) throw new Error("Resposta de visitas indisponivel.");
  return data as T;
}
export function recordVisitOutcome(id: number, revision: number, requestId: string, payload: VisitOutcomePayload) {
  return visitOutcomeRpc<OutcomeResult>("crm_visit_outcome_record", {
    p_id: id, p_expected_revision: revision, p_request_id: requestId, p_payload: payload,
  });
}
