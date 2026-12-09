import type { Task, Visit } from "./model";

export type AgendaKind = "task" | "visit";
export type AgendaSnapshot = { tasks: Task[]; visits: Visit[] };

export function agendaActive(kind: AgendaKind, status: string) {
  return kind === "task"
    ? !["concluida", "cancelada"].includes(status)
    : !["realizada", "cancelada"].includes(status);
}

export function agendaTime(row: Task | Visit) {
  return "due_at" in row ? row.due_at : row.scheduled_at;
}

// Editors have minute precision; persisted seconds must not hide a collision.
export function agendaConflicts(
  snapshot: AgendaSnapshot,
  candidate: { kind: AgendaKind; id?: number; date: string; brokerId: string; reservesSchedule?: boolean },
) {
  const existing = candidate.kind === "task" ? snapshot.tasks.find(row => row.id === candidate.id) : null;
  if (candidate.kind === "task" && (candidate.reservesSchedule ?? existing?.reserves_schedule) === false) return [];
  const instant = new Date(candidate.date).valueOf();
  if (!candidate.brokerId || !Number.isFinite(instant)) return [];
  return ([
    ...snapshot.tasks.map(row => ({ kind: "task" as const, row })),
    ...snapshot.visits.map(row => ({ kind: "visit" as const, row })),
  ]).filter(({ kind, row }) =>
    row.broker_id === candidate.brokerId &&
    !(kind === candidate.kind && row.id === candidate.id) &&
    agendaActive(kind, row.status) &&
    !(kind === "task" && ("reserves_schedule" in row && row.reserves_schedule === false || "deleted_at" in row && row.deleted_at)) &&
    Math.floor(new Date(agendaTime(row)).valueOf() / 60000) === Math.floor(instant / 60000),
  );
}

export function agendaEditError(
  snapshot: AgendaSnapshot,
  editing: Task | Visit | null,
  kind: AgendaKind,
  userId: string,
  brokerId: string,
  date: string,
  unavailable: boolean,
) {
  if (unavailable || !userId)
    return "Agenda indisponivel. Atualize os registros antes de salvar.";
  if (!brokerId)
    return "Selecione o responsavel pelo agendamento.";
  if (!Number.isFinite(new Date(date).valueOf()))
    return "Revise a data e o horario.";
  if (editing) {
    const current = (kind === "task" ? snapshot.tasks : snapshot.visits)
      .find(row => row.id === editing.id);
    if (!current || current.broker_id !== userId || brokerId !== current.broker_id)
      return "Este compromisso nao esta disponivel na sua carteira. Feche e reabra a agenda.";
    if (JSON.stringify(current) !== JSON.stringify(editing))
      return "O compromisso mudou nos registros carregados. Feche e reabra para revisar.";
    if (!agendaActive(kind, editing.status) &&
        new Date(date).valueOf() !== new Date(agendaTime(editing)).valueOf())
      return "Compromisso encerrado. Crie um novo agendamento para o proximo atendimento.";
  }
  return "";
}
