"use client";
import { useId, useRef, useState } from "react";
import { agendaActive, agendaConflicts, agendaEditError, agendaTime, type AgendaKind } from "@/lib/crm/agenda-conflicts";
import { useEntityIntent } from "./useEntityIntent";
import { TaskCompleteButton } from "./TaskCompleteButton";
import { AgendaEditor } from "./AgendaEditor";
import { VisitOutcomes } from "./VisitOutcomes";
import { recordId } from "@/lib/crm/broker-workspace";
import { agendaStatusMatches, inAgendaPeriod, type AgendaPeriod } from "@/lib/crm/operations";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  List,
  CalendarClock,
  Info,
} from "lucide-react";
import { useWorkspace } from "./Workspace";
import { supabase } from "@/lib/supabase";
import {
  PageHeading,
  SectionState,
  NewButton,
  Empty,
  Badge,
  Modal,
  Button,
} from "./UI";
import { matches, dateTime, type Task, type Visit } from "@/lib/crm/model";

function GuardedAgendaEditor({ mode, editing, leadSeed, onClose, onCancel, onDirty }: {
  mode: AgendaKind;
  editing: Task | Visit | null;
  leadSeed: number | null;
  onClose: () => void;
  onCancel: () => void;
  onDirty: () => void;
}) {
  const ctx = useWorkspace();
  const [error, setError] = useState("");
  const errorId = useId();
  const alert = useRef<HTMLDivElement>(null);
  const current = editing && (mode === "task" ? ctx.data.tasks : ctx.data.visits).find(row => row.id === editing.id);
  if (editing && (!ctx.userId || editing.broker_id !== ctx.userId || current?.broker_id !== ctx.userId))
    return <div role="alert">Este compromisso nao esta disponivel na sua carteira. Feche e reabra a agenda.</div>;
  return <div
    onSubmitCapture={event => {
      if (!(event.target instanceof HTMLFormElement)) return;
      const form = new FormData(event.target);
      const date = String(form.get(mode === "task" ? "due_at" : "scheduled_at") || "");
      // Match the existing editor's lead-derived owner, not just the select value.
      const lead = mode === "task" ? ctx.data.leads.find(row => row.id === Number(form.get("lead_id"))) : null;
      const brokerId = lead?.broker_id || (ctx.operations ? String(form.get("broker_id") || "") : ctx.userId);
      let message = agendaEditError(ctx.data, editing, mode, ctx.userId, brokerId, date,
        ctx.loading || ctx.refreshing || ctx.busy || !!(ctx.errors.tasks || ctx.errors.visits || ctx.errors.session));
      if (!message && (!editing || agendaActive(mode, editing.status))) {
        const conflicts = agendaConflicts(ctx.data, { kind: mode, id: editing?.id, date, brokerId });
        if (conflicts.length) message = `Horario ocupado nos registros carregados: ${conflicts.map(({ kind, row }) =>
          `${kind === "task" && "title" in row ? row.title : "Visita"} (${dateTime(agendaTime(row))})`).join("; ")}. Escolha outro horario.`;
      }
      setError(message);
      if (message) {
        event.preventDefault();
        event.stopPropagation();
        alert.current?.focus();
      }
    }}
  >
    <span id={`${errorId}-scope`} title="Mesmo minuto por responsável nos registros carregados, até 500 por tabela. Duração, deslocamento e outros registros não são verificados." style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Info size={16} aria-hidden="true" /> Verificação local de horários</span>
    {editing && <p>Horario atual: <strong>{dateTime(agendaTime(editing))}</strong>. O estado e os vinculos sao preservados.</p>}
    <div ref={alert} tabIndex={-1} role="alert" id={errorId} style={{ overflowWrap: "anywhere" }}>{error}</div>
    <div role="group" aria-label="Agendamento com verificacao local" aria-describedby={`${errorId}-scope ${errorId}`}>
      <AgendaEditor mode={mode} editing={editing} leadSeed={leadSeed} onClose={onClose} onCancel={onCancel} onDirty={onDirty} />
    </div>
  </div>;
}

export function Agenda() {
  const ctx = useWorkspace();
  const [tab, setTab] = useState("calendar");
  const [month, setMonth] = useState(
    () => new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  );
  const [mode, setMode] = useState("");
  const [editing, setEditing] = useState<Task | Visit | null>(null);
  const [filter, setFilter] = useState("pending");
  const [period, setPeriod] = useState<AgendaPeriod>("all");
  const [leadSeed, setLeadSeed] = useState<number | null>(null);
  const dirty = useRef(false);
  function closeEditor() {
    dirty.current = false;
    setMode("");
    setEditing(null);
    setLeadSeed(null);
  }
  function cancelEditor() {
    if (ctx.busy) return;
    if (dirty.current && !window.confirm("Descartar as alteracoes deste agendamento?")) return;
    closeEditor();
  }
  useEntityIntent({
    "new:task": () => {
      const raw = new URLSearchParams(ctx.routeSearch).get("lead");
      const id = recordId(raw);
      if (raw && (!id || !ctx.data.leads.some((l) => l.id === id)))
        return false;
      setLeadSeed(id);
      setEditing(null);
      setMode("task");
      return true;
    },
    "new:visit": () => {
      setEditing(null);
      setMode("visit");
      return true;
    },
    task: (id) => {
      const row = ctx.data.tasks.find((t) => t.id === id);
      if (!row) return false;
      setEditing(row);
      setMode("task");
      return true;
    },
    visit: (id) => {
      const row = ctx.data.visits.find((v) => v.id === id);
      if (!row) return false;
      setEditing(row);
      setMode("visit");
      return true;
    },
  });
  const taskRows = ctx.data.tasks.filter(
    (t) =>
      matches(ctx.query, t.title, t.description,
        ctx.data.clients.find(c => c.id === t.client_id)?.name,
        ctx.data.properties.find(p => p.id === t.property_id)?.title) &&
      agendaStatusMatches("task", t.status, filter) && inAgendaPeriod(t.due_at, period),
  );
  const visitRows = ctx.data.visits.filter(
    (v) =>
      matches(
        ctx.query,
        v.notes,
        ctx.data.clients.find((c) => c.id === v.client_id)?.name,
        ctx.data.properties.find((p) => p.id === v.property_id)?.title,
      ) &&
      agendaStatusMatches("visit", v.status, filter) && inAgendaPeriod(v.scheduled_at, period),
  );
  const events = [
    ...taskRows.map((t) => ({
      id: `t${t.id}`,
      date: t.due_at,
      title: t.title,
      type: "task",
      row: t,
    })),
    ...visitRows.map((v) => ({
      id: `v${v.id}`,
      date: v.scheduled_at,
      title: `Visita · ${ctx.data.clients.find((c) => c.id === v.client_id)?.name || "Cliente"}`,
      type: "visit",
      row: v,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const days = Array.from(
    { length: 42 },
    (_, i) =>
      new Date(month.getFullYear(), month.getMonth(), 1 - month.getDay() + i),
  );
  const today = new Date().toDateString();
  const isTask = mode === "task";
  return (
    <>
      <PageHeading
        eyebrow="Organização do atendimento"
        title="Agenda e tarefas"
        description="Cada visita, retorno e compromisso no seu devido lugar."
        action={
          <>
            <Button
              secondary
              onClick={() => {
                setEditing(null);
                setMode("task");
              }}
            >
              Nova tarefa
            </Button>
            <NewButton
              onClick={() => {
                setEditing(null);
                setMode("visit");
              }}
            >
              Agendar visita
            </NewButton>
          </>
        }
      />
      <div className="crm-toolbar crm-agenda-toolbar">
        <select
          aria-label="Filtrar compromissos"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="pending">Pendentes</option>
          <option value="closed">Concluídos / cancelados</option>
          <option value="all">Todos os registros</option>
        </select>
        <select aria-label="Período dos compromissos" value={period} onChange={e => setPeriod(e.target.value as AgendaPeriod)}>
          <option value="all">Qualquer período</option>
          <option value="overdue">Prazo vencido</option>
          <option value="today">Hoje</option>
          <option value="week">Próximos 7 dias</option>
        </select>
        <div className="crm-view-toggle">
          <button
            className={tab === "calendar" ? "active" : ""}
            onClick={() => setTab("calendar")}
          >
            <CalendarDays size={15} />
            Calendário
          </button>
          <button
            className={tab === "tasks" ? "active" : ""}
            onClick={() => setTab("tasks")}
          >
            <Check size={15} />
            Tarefas
          </button>
          <button
            className={tab === "visits" ? "active" : ""}
            onClick={() => setTab("visits")}
          >
            <List size={15} />
            Visitas
          </button>
          <button aria-pressed={tab === "outcomes"} className={tab === "outcomes" ? "active" : ""} onClick={() => setTab("outcomes")}><CalendarClock size={15} /> Resultados</button>
        </div>
      </div>
      <SectionState tables={["tasks", "visits"]}>
        {tab === "outcomes" ? <VisitOutcomes /> : tab === "calendar" ? (
          <section className="crm-panel">
            <div className="crm-panel-head">
              <h2 style={{ textTransform: "capitalize" }}>
                {month.toLocaleDateString("pt-BR", {
                  month: "long",
                  year: "numeric",
                })}
              </h2>
              <div className="crm-calendar-controls">
                <button
                  className="crm-icon-button"
                  aria-label="Mês anterior"
                  onClick={() =>
                    setMonth(
                      new Date(month.getFullYear(), month.getMonth() - 1, 1),
                    )
                  }
                >
                  <ChevronLeft size={17} />
                </button>
                <Button
                  secondary
                  onClick={() =>
                    setMonth(
                      new Date(
                        new Date().getFullYear(),
                        new Date().getMonth(),
                        1,
                      ),
                    )
                  }
                >
                  Hoje
                </Button>
                <button
                  className="crm-icon-button"
                  aria-label="Próximo mês"
                  onClick={() =>
                    setMonth(
                      new Date(month.getFullYear(), month.getMonth() + 1, 1),
                    )
                  }
                >
                  <ChevronRight size={17} />
                </button>
              </div>
            </div>
            <div className="crm-calendar-grid">
              {["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map((d) => (
                <div className="crm-calendar-weekday" key={d}>
                  {d}
                </div>
              ))}
              {days.map((d) => (
                <div
                  key={d.toISOString()}
                  className={`crm-calendar-day ${d.getMonth() !== month.getMonth() ? "outside" : ""} ${d.toDateString() === today ? "today" : ""}`}
                >
                  <strong>{d.getDate()}</strong>
                  {events
                    .filter(
                      (e) =>
                        new Date(e.date).toDateString() === d.toDateString(),
                    )
                    .map((e) => (
                      <button
                        key={e.id}
                        title={`${dateTime(e.date)} · ${e.title}`}
                        onClick={() => {
                          setMode(e.type);
                          setEditing(e.row);
                        }}
                      >
                        {new Date(e.date).toLocaleTimeString("pt-BR", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}{" "}
                        {e.title}
                      </button>
                    ))}
                </div>
              ))}
            </div>
          </section>
        ) : (
          <div className="crm-panel crm-table-wrap">
            <table className="crm-table">
              <thead>
                <tr>
                  <th>{tab === "tasks" ? "Tarefa" : "Cliente / imóvel"}</th>
                  <th>Data e horário</th>
                  <th>Responsável</th>
                  <th>Situação</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                {tab === "tasks"
                  ? taskRows
                      .slice()
                      .sort((a, b) => a.due_at.localeCompare(b.due_at))
                      .map((t) => (
                        <tr key={t.id}>
                          <td>
                            <button
                              className="crm-link-button"
                              onClick={() => {
                                setMode("task");
                                setEditing(t);
                              }}
                            >
                              <strong>{t.title}</strong>
                            </button>
                            <small>{t.description}</small>
                          </td>
                          <td>
                            {dateTime(t.due_at)}
                            {new Date(t.due_at) < new Date() &&
                              t.status !== "concluida" && (
                                <small style={{ color: "#b66c65" }}>
                                  Prazo vencido
                                </small>
                              )}
                          </td>
                          <td>
                            {ctx.data.brokers.find((b) => b.id === t.broker_id)
                              ?.name || "Minha conta"}
                          </td>
                          <td>
                            <Badge
                              tone={
                                t.status === "concluida" ? "green" : "amber"
                              }
                            >
                              {t.status}
                            </Badge>
                          </td>
                          <td>
                            {agendaActive("task", t.status) && t.broker_id === ctx.userId && <Button secondary disabled={ctx.busy} onClick={() => { setMode("task"); setEditing(t); }}><CalendarClock size={16} /> Reagendar</Button>}
                            <TaskCompleteButton task={t} />
                          </td>
                        </tr>
                      ))
                  : visitRows.map((v) => (
                      <tr key={v.id}>
                        <td>
                          <button
                            className="crm-link-button"
                            onClick={() => {
                              setMode("visit");
                              setEditing(v);
                            }}
                          >
                            <strong>
                              {ctx.data.clients.find(
                                (c) => c.id === v.client_id,
                              )?.name || "Cliente"}
                            </strong>
                          </button>
                          <small>
                            {ctx.data.properties.find(
                              (p) => p.id === v.property_id,
                            )?.title || "Imóvel"}
                          </small>
                        </td>
                        <td>{dateTime(v.scheduled_at)}</td>
                        <td>
                          {ctx.data.brokers.find((b) => b.id === v.broker_id)
                            ?.name || "Minha conta"}
                        </td>
                        <td>
                          <Badge>{v.status}</Badge>
                        </td>
                        <td>
                          {agendaActive("visit", v.status) && v.broker_id === ctx.userId && <Button secondary disabled={ctx.busy} onClick={() => { setMode("visit"); setEditing(v); }}><CalendarClock size={16} /> Reagendar</Button>}
                          <select
                            aria-label="Situação da visita"
                            className="crm-compact-status"
                            value={v.status}
                            disabled={ctx.busy}
                            onChange={(e) => {
                              const status = e.target.value;
                              if (status === "remarcada") {
                                setMode("visit");
                                setEditing(v);
                                return;
                              }
                              const message = agendaEditError(ctx.data, v, "visit", ctx.userId, v.broker_id || "", v.scheduled_at,
                                ctx.loading || ctx.refreshing || !!(ctx.errors.tasks || ctx.errors.visits || ctx.errors.session));
                              if (message || (agendaActive("visit", status) && agendaConflicts(ctx.data, { kind: "visit", id: v.id, date: v.scheduled_at, brokerId: v.broker_id || "" }).length)) {
                                ctx.setNotice({ text: message || "Horario ocupado nos registros carregados. Reagende antes de reativar a visita.", error: true });
                                return;
                              }
                              void ctx.run(() =>
                                supabase
                                  .from("visits")
                                  .update({ status })
                                  .eq("id", v.id)
                                  .select("id")
                                  .single(),
                              );
                            }}
                          >
                            {[
                              "agendada",
                              "confirmada",
                              "realizada",
                              "cancelada",
                              "remarcada",
                            ].map((s) => (
                              <option key={s}>{s}</option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
            {(tab === "tasks" ? !taskRows.length : !visitRows.length) && (
              <Empty
                title="Nenhum compromisso encontrado"
                description="Agende a próxima ação ou ajuste os filtros."
              />
            )}
          </div>
        )}
      </SectionState>
      {mode && (
        <Modal
          title={`${editing ? "Editar" : "Novo"} ${isTask ? "compromisso" : "agendamento de visita"}`}
          description="As datas seguem o horário local do seu navegador."
          onClose={cancelEditor}
        >
          <GuardedAgendaEditor
            key={`${ctx.userId}:${ctx.role}:${mode}:${editing?.id || "new"}`}
            mode={isTask ? "task" : "visit"}
            editing={editing}
            leadSeed={leadSeed}
            onClose={closeEditor}
            onCancel={cancelEditor}
            onDirty={() => { dirty.current = true; }}
          />
        </Modal>
      )}
    </>
  );
}
