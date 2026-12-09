"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Archive, History, Pencil, Plus, RefreshCw, RotateCcw, Save, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useWorkspace } from "./Workspace";
import { Modal } from "./UI";
import {
  loadProposalWorkflow, NEGOTIATION_STATUSES, PROPOSAL_STATUSES, proposalBudget,
  ProposalWorkflowError, saveProposalWorkflow, statusProposalWorkflow, workflowRequest, workflowRpc,
  type WorkflowKind, type WorkflowNegotiation, type WorkflowProposal, type WorkflowSnapshot, type WorkflowTransport,
} from "@/lib/crm/proposal-workflow";

type Editor = { kind: WorkflowKind; row: WorkflowProposal | WorkflowNegotiation | null; proposalId?: number };
const money = (v: number | string | null) => v == null ? "Valor pendente" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const label = (s: string) => s.replaceAll("_", " ");

export function ProposalWorkflow({ client = supabase }: { client?: WorkflowTransport }) {
  const ctx = useWorkspace();
  return <WorkflowPanel key={`${ctx.userId}:${ctx.role}`} client={client} />;
}

function WorkflowPanel({ client }: { client: WorkflowTransport }) {
  const ctx = useWorkspace();
  const session = `${ctx.userId}:${ctx.role}`;
  const identity = useRef(session);
  const [snapshot, setSnapshot] = useState<{ session: string; routeSearch: string; data: WorkflowSnapshot } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [tab, setTab] = useState<WorkflowKind>("proposal");
  const [status, setStatus] = useState("");
  const [archived, setArchived] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [history, setHistory] = useState<{ kind: WorkflowKind; id: number } | null>(null);
  const [days, setDays] = useState(2);
  const pending = useRef<{ body: string; id: string } | null>(null);
  const lock = useRef(false);
  const consumed = useRef("");
  const generation = useRef(0);
  const data = snapshot?.session === session && snapshot.routeSearch === ctx.routeSearch ? snapshot.data : null;
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true); setEditor(null); setHistory(null); setSnapshot(null); setError("");
    try {
      const params = new URLSearchParams(ctx.routeSearch);
      const intentId = (key: string) => { const value = params.get(key); const id = Number(value); return value && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(id) ? id : undefined; };
      const next = await loadProposalWorkflow(client, { proposalId: intentId("proposal"), negotiationId: intentId("negotiation") });
      if (identity.current !== session || generation.current !== request) return;
      if (next.owner_id !== ctx.userId) throw new Error("A sessao mudou. Recarregue os dados.");
      setSnapshot({ session, routeSearch: ctx.routeSearch, data: next }); setDays(next.preference.days); setConflict(false);
    } catch (e) {
      if (identity.current === session && generation.current === request) setError(e instanceof Error ? e.message : "Falha ao carregar workflow.");
    } finally { if (identity.current === session && generation.current === request) setLoading(false); }
  }, [client, session, ctx.userId, ctx.routeSearch]);
  useEffect(() => {
    identity.current = session;
    generation.current++;
    const frame = requestAnimationFrame(() => { void refresh(); });
    return () => { cancelAnimationFrame(frame); identity.current = ""; };
  }, [refresh, session]);

  // useEntityIntent consumes intents before this independent RPC finishes loading.
  // Resolve the same query contract only against the authorized server snapshot.
  useEffect(() => {
    if (!data || loading) return;
    const key = `${session}:${ctx.routeSearch}`;
    if (consumed.current === key) return;
    consumed.current = key;
    const q = new URLSearchParams(ctx.routeSearch);
    const kind: WorkflowKind | null = q.get("novo") === "proposal" || q.has("proposal") ? "proposal"
      : q.get("novo") === "negotiation" || q.has("negotiation") ? "negotiation" : null;
    if (!kind) return;
    const frame = requestAnimationFrame(() => {
      const isNew = q.get("novo") === kind;
      const id = Number(q.get(kind));
      const row = kind === "proposal" ? data.proposals.find(p => p.id === id) : data.negotiations.find(n => n.id === id);
      if (!isNew && !row) { setError("Registro indisponivel na sua carteira."); return; }
      setTab(kind); setEditor({ kind, row: isNew ? null : row! });
    });
    return () => cancelAnimationFrame(frame);
  }, [data, loading, session, ctx.routeSearch]);

  async function mutate(body: unknown, action: (id: string) => Promise<unknown>) {
    if (lock.current || !data || conflict || identity.current !== session) return;
    lock.current = true; setBusy(true); setError("");
    pending.current = workflowRequest(pending.current, body);
    try {
      await action(pending.current.id);
      if (identity.current !== session) return;
      pending.current = null;
      await refresh();
    } catch (e) {
      if (identity.current === session) {
        setError(e instanceof Error ? e.message : "Falha ao salvar. Tente novamente.");
        if (e instanceof ProposalWorkflowError && e.code === "PT409") setConflict(true);
      }
    } finally { lock.current = false; if (identity.current === session) setBusy(false); }
  }
  const disabled = busy || loading || !data || conflict;
  const visible = data ? (tab === "proposal" ? data.proposals : data.negotiations).filter(row =>
    Boolean(row.workflow_archived_at) === archived && (!status || row.status === status)
    && (!ctx.query || JSON.stringify(row).toLowerCase().includes(ctx.query.toLowerCase())
      || data.clients.some(c => c.name.toLowerCase().includes(ctx.query.toLowerCase()) && (tab === "proposal" ? (row as WorkflowProposal).client_id === c.id : data.proposals.some(p => p.id === (row as WorkflowNegotiation).proposal_id && p.client_id === c.id))))) : [];
  const historyRows = data?.events.filter(e => history?.kind === "proposal" ? e.proposal_id === history.id : e.negotiation_id === history?.id) || [];

  return <section aria-label="Propostas e negociacoes" className="crm-panel" style={{ padding: 16, minWidth: 0 }}>
    <header className="crm-toolbar"><h2 style={{ fontSize: 22 }}>Propostas e negociacoes</h2>
      <button type="button" className="crm-link-button" title="Recarregar" aria-label="Recarregar propostas" disabled={busy} onClick={() => void refresh()}><RefreshCw size={18} /></button>
      <button type="button" className="crm-button" disabled={disabled} onClick={() => { pending.current = null; setEditor({ kind: tab, row: null }); }}><Plus size={16} /> {tab === "proposal" ? "Nova proposta" : "Nova negociacao"}</button>
    </header>
    {error && <p role="alert">{error}</p>}
    {loading && <p role="status">Carregando propostas...</p>}
    {data && <>
      {Object.values(data.coverage).some(c => c.truncated) && <p role="status">Recorte da sua carteira: {Object.entries(data.coverage).filter(([, c]) => c.truncated).map(([name, c]) => `${({ proposals: "propostas", negotiations: "negociacoes", clients: "clientes", properties: "imoveis", events: "eventos", tasks: "tarefas" } as Record<string, string>)[name]} ${c.loaded} de ${c.total}`).join("; ")}. Opcoes e historico limitados aos registros carregados.</p>}
      <div className="crm-toolbar" aria-label="Automacao de retorno">
        <label><input type="checkbox" checked={data.preference.enabled} disabled={disabled} onChange={e => {
          const enabled = e.target.checked;
          void mutate({ preference: enabled, days }, id => workflowRpc(client, "crm_proposal_followup_preference", { p_enabled: enabled, p_days: days, p_request_id: id }));
        }} /> Agendar retorno interno ao enviar proposta</label>
        <label>Prazo em dias <input aria-label="Prazo do retorno em dias" type="number" min={1} max={30} value={days} disabled={disabled} style={{ width: 70 }} onChange={e => setDays(Number(e.target.value))} /></label>
        <button type="button" title="Salvar prazo" aria-label="Salvar prazo de retorno" className="crm-link-button" disabled={disabled || !Number.isInteger(days) || days < 1 || days > 30} onClick={() => void mutate({ preference: data.preference.enabled, days }, id => workflowRpc(client, "crm_proposal_followup_preference", { p_enabled: data.preference.enabled, p_days: days, p_request_id: id }))}><Save size={18} /></button>
      </div>
      <div className="crm-tab-bar" role="tablist" aria-label="Registros comerciais">
        {(["proposal", "negotiation"] as const).map(kind => <button key={kind} type="button" role="tab" aria-selected={tab === kind} className={tab === kind ? "active" : ""} onClick={() => { setTab(kind); setStatus(""); }}>{kind === "proposal" ? "Propostas" : "Negociacoes"}</button>)}
      </div>
      <div className="crm-toolbar"><label>Situacao <select value={status} onChange={e => setStatus(e.target.value)}><option value="">Todas</option>{(tab === "proposal" ? PROPOSAL_STATUSES : NEGOTIATION_STATUSES).map(s => <option key={s} value={s}>{label(s)}</option>)}</select></label>
        <label><input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} /> Arquivados</label>
      </div>
      <div className="crm-table-wrap"><table className="crm-table"><thead><tr><th>Registro</th><th>Cliente / imovel</th><th>Valor</th><th>Situacao</th><th>Acoes</th></tr></thead><tbody>
        {visible.map(row => {
          const proposal = tab === "proposal" ? row as WorkflowProposal : data.proposals.find(p => p.id === (row as WorkflowNegotiation).proposal_id);
          return <tr key={row.id}><td>#{row.id}<small>Revisao {row.workflow_revision}</small></td>
            <td>{data.clients.find(c => c.id === proposal?.client_id)?.name || "Cliente indisponivel"}<small>{data.properties.find(p => p.id === proposal?.property_id)?.title || "Imovel indisponivel"}</small></td>
            <td>{money(proposal?.value ?? null)}</td><td><select aria-label={`Situacao da ${tab === "proposal" ? "proposta" : "negociacao"} ${row.id}`} value={row.status} disabled={disabled || !!row.workflow_archived_at} onChange={e => {
              const next = e.target.value;
              void mutate({ kind: tab, id: row.id, revision: row.workflow_revision, status: next }, id => statusProposalWorkflow(client, tab, row.id, row.workflow_revision, id, next));
            }}>{(tab === "proposal" ? PROPOSAL_STATUSES : NEGOTIATION_STATUSES).map(s => <option key={s} value={s}>{label(s)}</option>)}</select></td>
            <td><div className="crm-toolbar">
              <button type="button" className="crm-link-button" title="Editar" aria-label={`Editar ${row.id}`} disabled={disabled} onClick={() => { pending.current = null; setEditor({ kind: tab, row }); }}><Pencil size={18} /></button>
              <button type="button" className="crm-link-button" title="Historico" aria-label={`Historico ${row.id}`} onClick={() => setHistory({ kind: tab, id: row.id })}><History size={18} /></button>
              <button type="button" className="crm-link-button" title={archived ? "Restaurar" : "Arquivar"} aria-label={`${archived ? "Restaurar" : "Arquivar"} ${row.id}`} disabled={disabled} onClick={() => {
                if (!window.confirm(archived ? "Restaurar este registro?" : "Arquivar este registro preservando o historico?")) return;
                void mutate({ kind: tab, id: row.id, revision: row.workflow_revision, archived: !archived }, id => saveProposalWorkflow(client, tab, row.id, row.workflow_revision, id, { archived: !archived }));
              }}>{archived ? <RotateCcw size={18} /> : <Archive size={18} />}</button>
              {tab === "proposal" && !archived && <button type="button" className="crm-link-button" disabled={disabled} onClick={() => {
                const existing = data.negotiations.find(n => n.proposal_id === row.id && !n.workflow_archived_at && ["aberta", "em_andamento"].includes(n.status));
                pending.current = null; setEditor({ kind: "negotiation", row: existing || null, proposalId: row.id });
              }}>Negociar</button>}
            </div></td></tr>;
        })}
      </tbody></table></div>
      {!visible.length && <p>Nenhum registro encontrado.</p>}
      {editor && <Modal title={`${editor.row ? "Editar" : "Nova"} ${editor.kind === "proposal" ? "proposta" : "negociacao"}`} onClose={() => { if (!busy) setEditor(null); }}>
        <form key={`${editor.kind}:${editor.row?.id || "new"}`} className="crm-form" onSubmit={e => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          try {
            const payload: Record<string, unknown> = editor.kind === "proposal" ? {
              client_id: Number(f.get("client_id")), property_id: Number(f.get("property_id")),
              value: proposalBudget(String(f.get("value"))), workflow_terms: String(f.get("workflow_terms")), status: String(f.get("status")),
            } : { proposal_id: Number(f.get("proposal_id")), notes: String(f.get("notes")), status: String(f.get("status")) };
            void mutate({ kind: editor.kind, id: editor.row?.id || null, revision: editor.row?.workflow_revision || 0, payload }, id => saveProposalWorkflow(client, editor.kind, editor.row?.id || null, editor.row?.workflow_revision || 0, id, payload));
          } catch (e) { setError(e instanceof Error ? e.message : "Revise os campos."); }
        }}>
          {error && <p role="alert">{error}</p>}
          <fieldset disabled={disabled} style={{ border: 0, padding: 0, minWidth: 0, display: "grid", gap: 12 }}>
            {editor.kind === "proposal" ? <>
              <label>Cliente<select name="client_id" required defaultValue={(editor.row as WorkflowProposal | null)?.client_id || ""}><option value="" disabled>Selecionar cliente</option>{data.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
              <label>Imovel<select name="property_id" required defaultValue={(editor.row as WorkflowProposal | null)?.property_id || ""}><option value="" disabled>Selecionar imovel</option>{data.properties.map(p => <option key={p.id} value={p.id}>{p.property_code} - {p.title}</option>)}</select></label>
              <label>Valor (R$)<input name="value" type="number" min="0.01" max="999999999999.99" step="0.01" required defaultValue={(editor.row as WorkflowProposal | null)?.value ?? ""} /></label>
              <label>Condicoes<textarea name="workflow_terms" maxLength={10000} rows={5} defaultValue={(editor.row as WorkflowProposal | null)?.workflow_terms || ""} /></label>
            </> : <>
              <label>Proposta<select name="proposal_id" required defaultValue={(editor.row as WorkflowNegotiation | null)?.proposal_id || editor.proposalId || ""} disabled={!!editor.row}>
                <option value="" disabled>Selecionar proposta</option>{data.proposals.filter(p => !p.workflow_archived_at).map(p => <option key={p.id} value={p.id}>#{p.id} - {data.clients.find(c => c.id === p.client_id)?.name} - {money(p.value)}</option>)}
              </select></label>
              {editor.row && <input type="hidden" name="proposal_id" value={(editor.row as WorkflowNegotiation).proposal_id} />}
              <label>Condicoes<textarea name="notes" maxLength={10000} rows={5} defaultValue={(editor.row as WorkflowNegotiation | null)?.notes || ""} /></label>
            </>}
            <label>Situacao<select name="status" defaultValue={editor.row?.status || (editor.kind === "proposal" ? "rascunho" : "aberta")}>
              {(editor.kind === "proposal" ? PROPOSAL_STATUSES : NEGOTIATION_STATUSES).map(s => <option key={s} value={s}>{label(s)}</option>)}
            </select></label>
            <div className="crm-toolbar"><button className="crm-button" type="submit"><Save size={16} /> Salvar</button><button className="crm-link-button" type="button" onClick={() => setEditor(null)}><X size={16} /> Cancelar</button></div>
          </fieldset>
        </form>
      </Modal>}
      {history && <Modal title={`Historico #${history.id}`} onClose={() => setHistory(null)}>
        {!historyRows.length && <p>Nenhuma alteracao registrada neste workflow. Registro anterior a implantacao.</p>}
        <ol>{historyRows.map(event => <li key={event.id} style={{ marginBottom: 16, overflowWrap: "anywhere" }}>
          <strong>{event.negotiation_id ? `Negociacao #${event.negotiation_id}` : "Proposta"} - revisao {event.revision}</strong>
          <p>{new Date(event.created_at).toLocaleString("pt-BR")} - {event.operation === "INSERT" ? "Criacao" : "Alteracao"}</p>
          <dl>{["status", "value", "client_id", "property_id", "workflow_terms", "notes", "workflow_archived_at"].filter(key => event.after_data[key] !== event.before_data?.[key]).map(key => <div key={key}><dt>{({ status: "Situacao", value: "Valor", client_id: "Cliente", property_id: "Imovel", workflow_terms: "Condicoes", notes: "Condicoes da negociacao", workflow_archived_at: "Arquivado em" } as Record<string, string>)[key]}</dt><dd>{String(event.before_data?.[key] ?? "-")} para {String(event.after_data[key] ?? "-")}</dd></div>)}</dl>
        </li>)}</ol>
        {history.kind === "proposal" && <><h3>Retornos vinculados</h3>{data.tasks.filter(t => t.proposal_id === history.id).map(t => <p key={t.id}>{t.title} - {new Date(t.due_at).toLocaleString("pt-BR")} - {t.status}</p>)}</>}
      </Modal>}
    </>}
  </section>;
}

export default ProposalWorkflow;
