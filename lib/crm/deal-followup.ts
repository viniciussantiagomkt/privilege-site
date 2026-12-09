import type { Proposal, Task, WorkspaceData } from "./model";
import type { SupabaseClient } from "@supabase/supabase-js";

export const FOLLOWUP_STEPS = {
  retorno: "Retornar sobre a proposta",
  financiamento: "Confirmar próximo contato sobre financiamento",
  documentacao: "Confirmar pendências de documentação",
} as const;

export function followupMarker(id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Proposta inválida.");
  return `[deal-followup:v1:${id}]\n`;
}

export function ownFollowupProposal(data: WorkspaceData, userId: string, id: number) {
  if (!userId) return undefined;
  return data.proposals.find(p => p.id === id && p.broker_id === userId &&
    data.clients.some(c => c.id === p.client_id && c.broker_id === userId) &&
    data.properties.some(i => i.id === p.property_id));
}

export function linkedFollowup(task: Task, proposal: Proposal, userId: string) {
  return task.broker_id === userId && proposal.broker_id === userId &&
    task.client_id === proposal.client_id && task.property_id === proposal.property_id &&
    !!task.description?.startsWith(followupMarker(proposal.id));
}

export function followupPayload(proposal: Proposal, userId: string, step: string, due: string) {
  if (!userId || proposal.broker_id !== userId || !proposal.client_id || !proposal.property_id ||
    !["rascunho", "enviada", "em_negociacao", "aceita"].includes(proposal.status))
    throw new Error("Proposta indisponível para novo acompanhamento.");
  if (!Object.hasOwn(FOLLOWUP_STEPS, step)) throw new Error("Selecione o próximo passo.");
  const date = new Date(due);
  if (!due || !Number.isFinite(date.valueOf())) throw new Error("Revise a data e o horário.");
  return {
    title: `${FOLLOWUP_STEPS[step as keyof typeof FOLLOWUP_STEPS]} · Proposta #${proposal.id}`,
    description: `${followupMarker(proposal.id)}Acompanhamento operacional; não representa aprovação de crédito ou conferência documental. Não incluir dados financeiros ou documentos sensíveis.`,
    broker_id: userId, client_id: proposal.client_id, property_id: proposal.property_id,
    lead_id: null, due_at: date.toISOString(), status: "pendente",
  };
}

export async function persistFollowup(client: Pick<SupabaseClient, "from">, payload: ReturnType<typeof followupPayload>, actionId: string) {
  const result = await client.from("tasks").upsert({ ...payload, quick_action_id: actionId },
    { onConflict: "quick_action_id", ignoreDuplicates: true }).select("id").maybeSingle();
  if (result.error) return result;
  if (result.data) return { error: null };
  // An ignored retry is successful only if the original row is still readable.
  return client.from("tasks").select("id").eq("broker_id", payload.broker_id)
    .eq("quick_action_id", actionId).single();
}
