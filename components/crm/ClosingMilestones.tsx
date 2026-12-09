"use client";
import { useEffect, useRef, useState } from "react";
import { Plus, RefreshCw, Save } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useWorkspace } from "./Workspace";
import { Button, Panel } from "./UI";
import { MILESTONE_LABELS, MILESTONE_STATES, EXTERNAL_ROLES, CREDIT_DECISIONS, readClosingMilestones, commandClosingMilestones, type MilestoneCommand, type MilestonesDetail } from "@/lib/crm/closing-milestones";

export function ClosingMilestones({ caseId }: { caseId: string }) {
  const ctx = useWorkspace();
  if (!ctx.userId || ctx.errors.session) return <p role="alert">Sessao indisponivel.</p>;
  return <MilestonesSession key={`${ctx.userId}:${ctx.role}:${caseId}`} caseId={caseId} />;
}
function MilestonesSession({ caseId }: { caseId: string }) {
  const [data, setData] = useState<MilestonesDetail | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const alive = useRef(false);
  const retry = useRef<{ payload: MilestoneCommand; id: string } | null>(null);
  const lock = useRef(false);
  useEffect(() => {
    alive.current = true;
    let current = true;
    readClosingMilestones(supabase, caseId).then(d => { if (current) setData(d); })
      .catch(e => { if (current) setError((e as Error).message); })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; alive.current = false; };
  }, [caseId]);
  async function run(payload?: MilestoneCommand) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(""); setData(null);
    try {
      if (payload) {
        if (JSON.stringify(retry.current?.payload) !== JSON.stringify(payload)) retry.current = { payload, id: crypto.randomUUID() };
        await commandClosingMilestones(supabase, payload, retry.current!.id);
        retry.current = null;
      }
      const fresh = await readClosingMilestones(supabase, caseId);
      if (alive.current) setData(fresh);
    } catch (e) { if (alive.current) setError((e as Error).message); }
    finally { lock.current = false; if (alive.current) { setPending(retry.current !== null); setBusy(false); } }
  }
  const closed = data?.case.phase === "concluido" || data?.case.phase === "cancelado";
  return <Panel title="Marcos do fechamento">
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Carregando marcos...</p>}
    <Button secondary disabled={busy} onClick={() => void run()}><RefreshCw size={16} /> Atualizar</Button>
    {pending && !busy && <Button secondary onClick={() => { if (retry.current) void run(retry.current.payload); }}><RefreshCw size={16} /> Repetir envio pendente</Button>}
    {data && <>
      <p>Responsavel interno: {data.case.owner_id} · Revisao {data.revision}</p>
      <p>Decisoes externas registradas manualmente; sem verificacao bancaria.</p>
      {!data.milestones.length && <Button disabled={busy || closed} onClick={() => void run({ action: "initialize", case_id: caseId, revision: data.revision })}><Plus size={16} /> Iniciar marcos</Button>}
      <ol className="space-y-4">{data.milestones.map(m => <li key={`${m.stage}:${m.revision}`}>
        <form onSubmit={e => {
          e.preventDefault(); const f = new FormData(e.currentTarget);
          void run({ action: "update", case_id: caseId, revision: data.revision, stage: m.stage,
            status: f.get("status") as typeof m.status, due_at: new Date(String(f.get("due"))).toISOString(),
            external_role: f.get("external") as typeof m.external_role, reference: String(f.get("reference")),
            decision: m.stage === "analise_credito" ? f.get("decision") as typeof m.decision : "nao_informada" });
        }}>
          <fieldset disabled={busy || closed} className="flex min-w-0 flex-wrap gap-3">
            <legend>{MILESTONE_LABELS[m.stage]} · Revisao {m.revision}</legend>
            <label>Estado <select name="status" defaultValue={m.status}>{Object.entries(MILESTONE_STATES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label>Prazo <input type="datetime-local" name="due" required defaultValue={localDate(m.due_at)} /></label>
            <label>Papel externo <select name="external" defaultValue={m.external_role}>{Object.entries(EXTERNAL_ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label>Protocolo / referencia <input name="reference" maxLength={120} defaultValue={m.reference} /></label>
            {m.stage === "analise_credito" && <label>Decisao externa <select name="decision" defaultValue={m.decision}>{Object.entries(CREDIT_DECISIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>}
            <Button type="submit"><Save size={16} /> Registrar</Button>
          </fieldset>
        </form>
      </li>)}</ol>
      <h4>Historico</h4>
      <ol>{data.history.map(h => <li key={h.revision}><details><summary>Revisao {h.revision} · {new Date(h.happened_at).toLocaleString("pt-BR")} · {h.actor_id}</summary>
        <ul>{h.snapshot.milestones.map(m => <li key={m.stage} className="break-words">{MILESTONE_LABELS[m.stage]} · {MILESTONE_STATES[m.status]} · {new Date(m.due_at).toLocaleString("pt-BR")} · {m.responsible_id} · {EXTERNAL_ROLES[m.external_role]} · {m.reference || "Sem referencia"} · {CREDIT_DECISIONS[m.decision]}</li>)}</ul>
      </details></li>)}</ol>
    </>}
  </Panel>;
}
function localDate(value: string) {
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
