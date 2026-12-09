"use client";
import { useEffect, useRef, useState } from "react";
import { Plus, RefreshCw, Check, ArrowRight, Save, Bell } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useWorkspace } from "./Workspace";
import { Button, Panel } from "./UI";
import { ClosingMilestones } from "./ClosingMilestones";
import { HousingSimulator } from "./HousingSimulator";
import { CLOSING_LABELS, CLOSING_NEXT, CLOSING_PHASES, closingCommand, closingDetail, closingFollowups, listClosingCases,
  type ClosingCase, type ClosingCommand, type ClosingDetail, type ClosingItem } from "@/lib/crm/closing-cases";

export function ClosingCases() {
  const ctx = useWorkspace();
  if (!ctx.userId || ctx.errors.session) return <Panel title="Financiamento e documentacao"><p role="alert">Sessao indisponivel. Reabra a sessao.</p></Panel>;
  // A new identity remounts all private state, including retry tokens.
  return <ClosingCasesSession key={`${ctx.userId}:${ctx.role}`} userId={ctx.userId} />;
}
function ClosingCasesSession({ userId }: { userId: string }) {
  const ctx = useWorkspace();
  const [rows, setRows] = useState<ClosingCase[]>([]);
  const [detail, setDetail] = useState<ClosingDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const [phase, setPhase] = useState("");
  const [kind, setKind] = useState("");
  const retry = useRef<{ json: string; id: string } | null>(null);
  const alive = useRef(true);
  const sequence = useRef(0);
  useEffect(() => {
    alive.current = true;
    void listClosingCases(supabase).then(data => {
      if (alive.current) { setRows(data); setMore(data.length === 100); setReady(true); }
    }).catch(e => { if (alive.current) setError(String(e.message)); });
    return () => { alive.current = false; };
  }, []);
  async function refresh(append = false) {
    setBusy(true); setError(""); setDetail(null); sequence.current++;
    try {
      const data = await listClosingCases(supabase, append ? rows.at(-1) : undefined);
      if (!alive.current) return;
      setRows(old => append ? [...old, ...data] : data); setMore(data.length === 100); setReady(true);
    } catch (e) { if (alive.current) { setRows([]); setReady(false); setError((e as Error).message); } }
    finally { if (alive.current) setBusy(false); }
  }
  async function open(id: string) {
    const seq = ++sequence.current;
    setBusy(true); setError(""); setDetail(null);
    try { const data = await closingDetail(supabase, id); if (alive.current && seq === sequence.current) setDetail(data); }
    catch (e) { if (alive.current && seq === sequence.current) setError((e as Error).message); }
    finally { if (alive.current) setBusy(false); }
  }
  async function mutate(payload: ClosingCommand) {
    if (busy || !ready || !userId) return;
    const json = JSON.stringify(payload);
    if (retry.current?.json !== json) retry.current = { json, id: crypto.randomUUID() };
    setBusy(true); setError("");
    try {
      const result = await closingCommand(supabase, payload, retry.current.id);
      retry.current = null;
      const [data, selected] = await Promise.all([listClosingCases(supabase), closingDetail(supabase, result.case_id)]);
      if (alive.current) { setRows(data); setMore(data.length === 100); setDetail(selected); }
    } catch (e) { if (alive.current) { setDetail(null); setReady(false); setRows([]); setError((e as Error).message); } }
    finally { if (alive.current) setBusy(false); }
  }
  const proposals = ctx.data.proposals.filter(p => p.broker_id === userId && p.client_id && p.property_id &&
    ctx.data.clients.some(c => c.id === p.client_id && c.broker_id === userId) &&
    ctx.data.properties.some(i => i.id === p.property_id && (i.owner_id === userId || i.broker_id === userId)));
  const blocked = busy || !ready || !userId;
  function proposalLabel(proposalId: number, ownerId = userId) {
    const base = `Proposta #${proposalId}`;
    if (ownerId !== userId || ctx.loading || ctx.errors.session || ctx.errors.proposals) return base;
    const proposal = ctx.data.proposals.find(p => p.id === proposalId && p.broker_id === userId);
    if (!proposal) return base;
    const client = !ctx.errors.clients && ctx.data.clients.find(c => c.id === proposal.client_id && c.broker_id === userId);
    const property = !ctx.errors.properties && ctx.data.properties.find(p => p.id === proposal.property_id && (p.owner_id === userId || p.broker_id === userId));
    return [base, client && client.name.trim(), property && property.title.trim()].filter(Boolean).join(" · ");
  }
  const visibleRows = rows.filter(row => (!phase || row.phase === phase) && (!kind || row.kind === kind));
  const c = detail?.case;
  return <><Panel title="Financiamento e documentacao">
    <p role="note">Controle manual de pendencias. Nao representa aprovacao de credito nem armazenamento de documentos.</p>
    {error && <p role="alert">{error}</p>}
    <Button secondary disabled={busy} onClick={() => void refresh()}><RefreshCw size={16} /> Atualizar</Button>
    <Button secondary disabled={blocked} onClick={async () => {
      setBusy(true); setError("");
      try { await closingFollowups(supabase); await ctx.reload(); }
      catch (e) { if (alive.current) setError((e as Error).message); }
      finally { if (alive.current) setBusy(false); }
    }}><Bell size={16} /> Verificar prazos</Button>
    <form onSubmit={e => {
      e.preventDefault(); const f = new FormData(e.currentTarget);
      void mutate({ action: "create", proposal_id: Number(f.get("proposal")), kind: f.get("kind") as ClosingCase["kind"], due_at: new Date(String(f.get("due"))).toISOString() });
    }}>
      <fieldset disabled={blocked || ctx.loading || ["proposals", "clients", "properties", "session"].some(k => !!ctx.errors[k])}>
        <legend>Novo caso</legend>
        <label>Proposta <select name="proposal" required defaultValue=""><option value="" disabled>Selecionar</option>{proposals.map(p => <option key={p.id} value={p.id}>{proposalLabel(p.id)}</option>)}</select></label>
        <label>Tipo <select name="kind"><option value="financiamento">Financiamento</option><option value="documentacao">Documentacao</option></select></label>
        <label>Prazo <input name="due" type="datetime-local" required /></label>
        <Button type="submit"><Plus size={16} /> Criar caso</Button>
      </fieldset>
    </form>
    <div aria-label="Filtros dos casos carregados">
      <label>Fase <select value={phase} onChange={e => setPhase(e.target.value)}><option value="">Todas as fases</option>{Object.entries(CLOSING_PHASES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>Tipo de caso <select value={kind} onChange={e => setKind(e.target.value)}><option value="">Todos os tipos</option><option value="financiamento">Financiamento</option><option value="documentacao">Documentacao</option></select></label>
    </div>
    {ready && <p role="status">{visibleRows.length} exibidos de {rows.length} casos carregados. {more ? "Cobertura parcial: ainda pode haver mais casos. Filtros aplicados apenas aos carregados." : "Fim da lista carregada."}</p>}
    <ul>{visibleRows.map(row => <li key={row.id}><Button secondary disabled={busy} onClick={() => void open(row.id)}>{proposalLabel(row.proposal_id, row.owner_id)} · {row.kind === "financiamento" ? "Financiamento" : "Documentacao"} · {CLOSING_PHASES[row.phase]} · {new Date(row.due_at).toLocaleString("pt-BR")}</Button></li>)}</ul>
    {ready && rows.length === 0 && <p>Nenhum caso disponivel.</p>}
    {ready && rows.length > 0 && visibleRows.length === 0 && <p>Nenhum caso carregado corresponde aos filtros.</p>}
    {more && <Button secondary disabled={blocked} onClick={() => void refresh(true)}>Mais casos</Button>}
    {detail && c && <section aria-label="Caso selecionado">
      <h3>{proposalLabel(c.proposal_id, c.owner_id)} · {CLOSING_PHASES[c.phase]}</h3>
      <p>Responsavel: voce · Revisao {c.revision}</p>
      <form key={`${c.id}:${c.revision}`} onSubmit={e => { e.preventDefault(); void mutate({ action: "deadline", case_id: c.id, revision: c.revision, due_at: new Date(String(new FormData(e.currentTarget).get("due"))).toISOString() }); }}>
        <label>Prazo do caso <input type="datetime-local" name="due" required disabled={blocked || !CLOSING_NEXT[c.phase].length} /></label>
        <Button type="submit" disabled={blocked || !CLOSING_NEXT[c.phase].length}><Save size={16} /> Salvar prazo</Button>
      </form>
      <ul>{detail.items.map(item => <li key={`${item.id}:${item.revision}`}>
        <form onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); void mutate({ action: "mark_item", case_id: c.id, revision: c.revision, item_id: item.id, item_revision: item.revision, status: f.get("status") as ClosingItem["status"], due_at: new Date(String(f.get("due"))).toISOString() }); }}>
          <fieldset disabled={blocked || !CLOSING_NEXT[c.phase].length}><legend>{CLOSING_LABELS[item.label]} · Revisao {item.revision}</legend>
            <label>Estado <select name="status" defaultValue={item.status}><option value="pendente">Pendente</option><option value="conferido">Conferido manualmente</option><option value="dispensado">Dispensado</option></select></label>
            <label>Prazo <input name="due" type="datetime-local" required defaultValue={localDate(item.due_at)} /></label>
            <Button type="submit"><Check size={16} /> Registrar</Button>
          </fieldset>
        </form>
      </li>)}</ul>
      <form onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); void mutate({ action: "add_item", case_id: c.id, revision: c.revision, label: f.get("label") as ClosingItem["label"], due_at: new Date(String(f.get("due"))).toISOString() }); }}>
        <fieldset disabled={blocked || !CLOSING_NEXT[c.phase].length}><legend>Adicionar pendencia</legend>
          <label>Categoria <select name="label" required>{Object.entries(CLOSING_LABELS).filter(([key]) => !detail.items.some(i => i.label === key)).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label>Prazo <input name="due" type="datetime-local" required /></label><Button type="submit"><Plus size={16} /> Adicionar</Button>
        </fieldset>
      </form>
      <div>{CLOSING_NEXT[c.phase].map(phase => <Button key={phase} disabled={blocked} onClick={() => void mutate({ action: "phase", case_id: c.id, revision: c.revision, phase })}><ArrowRight size={16} /> {CLOSING_PHASES[phase]}</Button>)}</div>
      <h4>Historico</h4>
      <ol>{detail.history.map(h => <li key={h.revision}><details><summary>{new Date(h.happened_at).toLocaleString("pt-BR")} · {h.action} · Revisao {h.revision} · Ator {h.actor_id}</summary><p>{CLOSING_PHASES[h.snapshot.case.phase]} · Prazo {new Date(h.snapshot.case.due_at).toLocaleString("pt-BR")}</p><ul>{h.snapshot.items.map(i => <li key={i.id}>{CLOSING_LABELS[i.label]} · {i.status} · {new Date(i.due_at).toLocaleString("pt-BR")}</li>)}</ul></details></li>)}</ol>
    </section>}
  </Panel>{c && <ClosingMilestones key={`${c.id}:${c.revision}`} caseId={c.id} />}<HousingSimulator /></>;
}
function localDate(value: string) {
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
