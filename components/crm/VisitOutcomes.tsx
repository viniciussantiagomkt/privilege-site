"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { RefreshCw, Save } from "lucide-react";
import { useWorkspace } from "./Workspace";
import { recordVisitOutcome, visitOutcomeRpc, type OutcomeDetail, type OutcomeVisit, type VisitOutcome, type VisitOutcomePayload } from "@/lib/crm/visit-outcomes";

const labels: Record<VisitOutcome, string> = { confirmed: "Confirmacao manual", completed: "Realizada", cancelled: "Cancelada", absent: "Ausencia", rescheduled: "Reagendada" };
const date = (value: string) => new Date(value).toLocaleString("pt-BR");
const localDate = (value: string) => {
  const d = new Date(value);
  return new Date(d.valueOf() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const message = (e: unknown) => e instanceof Error ? e.message : "Falha ao carregar visitas.";

export function VisitOutcomes() {
  const ctx = useWorkspace();
  return <VisitOutcomeSession key={`${ctx.userId}:${ctx.role}:${ctx.loading}:${Boolean(ctx.errors.session)}`}
    unavailable={!ctx.userId || ctx.loading || Boolean(ctx.errors.session)} />;
}

function VisitOutcomeSession({ unavailable }: { unavailable: boolean }) {
  const { reload } = useWorkspace();
  const [rows, setRows] = useState<OutcomeVisit[]>([]);
  const [detail, setDetail] = useState<OutcomeDetail | null>(null);
  const [outcome, setOutcome] = useState<VisitOutcome>("completed");
  const [followup, setFollowup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [more, setMore] = useState(false);
  const [historyMore, setHistoryMore] = useState(false);
  const alive = useRef(true);
  const generation = useRef(0);
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const lock = useRef(false);

  const load = useCallback(async (before: number | null = null) => {
    const token = ++generation.current;
    setDetail(null); setError(""); setLoading(true);
    if (before === null) setRows([]);
    try {
      if (unavailable) throw new Error("Sessao indisponivel.");
      const page = await visitOutcomeRpc<OutcomeVisit[]>("crm_visit_outcome_list", { p_before: before });
      if (alive.current && token === generation.current) {
        setRows(old => before === null ? page : [...old, ...page]); setMore(page.length === 50);
      }
    } catch (e) { if (alive.current && token === generation.current) { setRows([]); setError(message(e)); } }
    finally { if (alive.current && token === generation.current) setLoading(false); }
  }, [unavailable]);
  useEffect(() => {
    alive.current = true;
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => { alive.current = false; window.clearTimeout(timer); };
  }, [load]);

  async function select(id: number, before: number | null = null) {
    const token = ++generation.current;
    setError(""); setBusy(true);
    if (before === null) { setDetail(null); setNotice(""); }
    try {
      const value = await visitOutcomeRpc<OutcomeDetail>("crm_visit_outcome_detail", { p_id: id, p_before_revision: before });
      if (alive.current && token === generation.current) {
        setDetail(old => before !== null && old ? { ...value, events: [...old.events, ...value.events] } : value);
        setHistoryMore(value.events.length === 50);
        if (before === null) { setOutcome(value.visit.outcome_payload?.outcome ?? "completed"); setFollowup(Boolean(value.visit.outcome_payload?.followup_due_at)); }
      }
    } catch (e) { if (alive.current && token === generation.current) { setDetail(null); setError(message(e)); } }
    finally { if (alive.current && token === generation.current) setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || unavailable || lock.current || busy) return;
    const values = new FormData(event.currentTarget);
    const visit = detail.visit;
    lock.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const payload: VisitOutcomePayload = {
        client_id: visit.client_id, property_id: visit.property_id, outcome,
        result: String(values.get("result") || "").trim(), reason: String(values.get("reason") || "").trim(),
        scheduled_at: outcome === "rescheduled" ? new Date(String(values.get("scheduled_at"))).toISOString() : visit.scheduled_at,
        occurred_at: ["completed", "absent"].includes(outcome) ? new Date(String(values.get("occurred_at"))).toISOString() : null,
        followup_due_at: followup ? new Date(String(values.get("followup_due_at"))).toISOString() : null,
        followup_title: followup ? String(values.get("followup_title") || "").trim() : null,
      };
      const signature = JSON.stringify([visit.id, visit.outcome_revision, payload]);
      if (pending.current?.signature !== signature) pending.current = { signature, id: crypto.randomUUID() };
      const result = await recordVisitOutcome(visit.id, visit.outcome_revision, pending.current.id, payload);
      pending.current = null;
      if (alive.current) {
        await select(visit.id);
        await reload();
        setNotice(result.changed ? "Resultado registrado." : "Nenhuma alteracao necessaria.");
      }
    } catch (e) { if (alive.current) setError(message(e)); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }

  return <section className="space-y-4 border-t border-gray-200 py-5" aria-label="Resultados de visitas">
    <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">Resultados de visitas</h2>
      <button type="button" title="Atualizar visitas" aria-label="Atualizar visitas" disabled={busy || loading || unavailable} onClick={() => void load()}><RefreshCw size={18} /></button></div>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {loading && <p role="status">Carregando visitas...</p>}
    {!loading && !error && !rows.length && <p>Nenhuma visita disponivel.</p>}
    <label className="block">Visita<select className="block w-full rounded border p-2" disabled={loading || busy || unavailable} value={detail?.visit.id ?? ""} onChange={e => { if (e.target.value) void select(Number(e.target.value)); else setDetail(null); }}>
      <option value="">Selecionar visita</option>{rows.map(v => <option key={v.id} value={v.id}>#{v.id} | {v.client_name} | {v.property_title} | {date(v.scheduled_at)} | {v.status}</option>)}
    </select></label>
    {more && <button type="button" disabled={loading || busy} onClick={() => void load(rows.at(-1)!.id)}>Mais visitas</button>}
    {detail && <>
      <p>Visita #{detail.visit.id} | {date(detail.visit.scheduled_at)} | {detail.visit.status} | Revisao {detail.visit.outcome_revision}</p>
      <form key={`${detail.visit.id}:${detail.visit.outcome_revision}`} onSubmit={submit} className="space-y-3">
        <fieldset disabled={busy || unavailable} className="grid gap-3 sm:grid-cols-2">
          <label>Resultado<select className="block w-full rounded border p-2" value={outcome} onChange={e => setOutcome(e.target.value as VisitOutcome)}>{Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          {outcome === "rescheduled" && <label>Novo horario<input className="block w-full rounded border p-2" type="datetime-local" name="scheduled_at" required defaultValue={localDate(detail.visit.scheduled_at)} /></label>}
          {["completed", "absent"].includes(outcome) && <label>Data efetiva<input className="block w-full rounded border p-2" type="datetime-local" name="occurred_at" required defaultValue={localDate(detail.visit.outcome_payload?.occurred_at || new Date().toISOString())} /></label>}
          <label>Relato<textarea className="block w-full rounded border p-2" name="result" required maxLength={2000} defaultValue={detail.visit.outcome_payload?.result ?? ""} /></label>
          <label>Motivo<textarea className="block w-full rounded border p-2" name="reason" required maxLength={500} defaultValue={detail.visit.outcome_payload?.reason ?? ""} /></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={followup} onChange={e => setFollowup(e.target.checked)} />Criar tarefa de retorno</label>
          {followup && <><label>Prazo do retorno<input className="block w-full rounded border p-2" type="datetime-local" name="followup_due_at" required defaultValue={detail.visit.outcome_payload?.followup_due_at ? localDate(detail.visit.outcome_payload.followup_due_at) : ""} /></label>
            <label>Tarefa<input className="block w-full rounded border p-2" name="followup_title" required maxLength={200} defaultValue={detail.visit.outcome_payload?.followup_title ?? ""} /></label></>}
          <button className="flex items-center gap-2 rounded border p-2" type="submit"><Save size={16} />Registrar resultado</button>
        </fieldset>
      </form>
      <h3 className="font-semibold">Historico</h3>
      {!detail.events.length && <p>Nenhum evento registrado.</p>}
      <ol className="space-y-3">{detail.events.map(e => <li className="break-words border-b py-2" key={e.id}>
        <p>Revisao {e.revision} | {date(e.created_at)} | Responsavel {e.actor_id ?? "Sistema"}</p>
        <p>{e.before_data.status} → {e.after_data.status} | {date(e.before_data.scheduled_at)} → {date(e.after_data.scheduled_at)}</p>
        {e.after_data.outcome_payload && <><p>{labels[e.after_data.outcome_payload.outcome]}: {e.after_data.outcome_payload.result}</p><p>Motivo: {e.after_data.outcome_payload.reason}</p>
          {e.after_data.outcome_payload.occurred_at && <p>Data efetiva: {date(e.after_data.outcome_payload.occurred_at)}</p>}</>}
        {e.followup && <p>Tarefa #{e.followup.id}: {e.followup.title} | {date(e.followup.due_at)} | {e.followup.status}</p>}
      </li>)}</ol>
      {historyMore && <button disabled={busy} type="button" onClick={() => void select(detail.visit.id, detail.events.at(-1)!.revision)}>Historico anterior</button>}
    </>}
  </section>;
}
