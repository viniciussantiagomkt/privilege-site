"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { RefreshCw } from "lucide-react";
import { useWorkspace } from "./Workspace";
import { changePartnership, partnershipPercentage, partnershipRpc, type Partnership, type PartnershipAction,
  type PartnershipHistory, type PartnershipOptions, type PartnershipReview, type PartnershipSnapshot } from "@/lib/crm/partnerships";

const actions: Record<PartnershipAction, string> = {
  invite: "Convidar", revise: "Propor nova versao", approve: "Autorizar como captador",
  accept: "Aceitar como parceiro", review: "Aprovar condicoes financeiras", revoke: "Revogar",
};
const statuses: Record<Partnership["status"], string> = {
  pending: "Pendente", active: "Ativa", revoked: "Revogada",
};

export function Partnerships() {
  const ctx = useWorkspace();
  // Remount private state before displaying a changed identity or role.
  return <PartnershipSession key={`${ctx.userId}:${ctx.role}:${Boolean(ctx.errors.session)}:${ctx.loading}`} userId={ctx.userId} operations={ctx.operations}
    unavailable={ctx.loading || Boolean(ctx.errors.session) || !ctx.userId} />;
}

function PartnershipSession({ userId, operations, unavailable }: { userId: string; operations: boolean; unavailable: boolean }) {
  const [rows, setRows] = useState<Partnership[]>([]);
  const [options, setOptions] = useState<PartnershipOptions>({ brokers: [], properties: [] });
  const [reviews, setReviews] = useState<PartnershipReview[]>([]);
  const [selection, setSelection] = useState<Partnership | null>(null);
  const [history, setHistory] = useState<PartnershipHistory | null>(null);
  const [snapshot, setSnapshot] = useState<PartnershipSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [edit, setEdit] = useState(false);
  const generation = useRef(0);
  const alive = useRef(true);
  const request = useRef<{ signature: string; id: string } | null>(null);
  const inviteId = useRef<string | null>(null);
  const propertyTitle = (id: number) => options.properties.find(p => p.id === id)?.title.trim() || `Imovel #${id}`;
  const brokerName = (id: string) => options.brokers.find(b => b.id === id)?.name.trim()
    || (id === userId ? "Voce" : selection?.owner_id === id ? "Captador (nome indisponivel)"
      : selection?.partner_id === id ? "Parceiro (nome indisponivel)" : "Participante (nome indisponivel)");

  const clear = useCallback(() => {
    setRows([]); setOptions({ brokers: [], properties: [] }); setReviews([]);
    setSelection(null); setHistory(null); setSnapshot(null);
  }, []);
  const load = useCallback(async () => {
    const token = ++generation.current;
    clear(); setLoading(true); setError("");
    try {
      if (unavailable) throw new Error("Sessao indisponivel.");
      const broker = !operations;
      const list = broker ? await partnershipRpc<Partnership[]>("crm_partnership_list") : [];
      const opts = broker ? await partnershipRpc<PartnershipOptions>("crm_partnership_options") : { brokers: [], properties: [] };
      const queue = operations ? await partnershipRpc<PartnershipReview[]>("crm_partnership_review_queue") : [];
      if (alive.current && token === generation.current) { setRows(list); setOptions(opts); setReviews(queue); }
    } catch (e) {
      if (alive.current && token === generation.current) { clear(); setError(message(e)); }
    } finally { if (alive.current && token === generation.current) setLoading(false); }
  }, [clear, operations, unavailable]);
  useEffect(() => {
    alive.current = true;
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => { alive.current = false; window.clearTimeout(timer); };
  }, [load]);

  async function detail(row: Partnership) {
    const token = ++generation.current;
    setSnapshot(null); setHistory(null); setSelection(null); setError(""); setBusy(true);
    try {
      const h = await partnershipRpc<PartnershipHistory>("crm_partnership_history", { p_id: row.id });
      if (alive.current && token === generation.current) { setHistory(h); setSelection(row); setEdit(false); }
    } catch (e) { if (alive.current && token === generation.current) { clear(); setError(message(e)); } }
    finally { if (alive.current) setBusy(false); }
  }
  async function mutate(action: PartnershipAction, row: { id: string; revision: number }, values = {}) {
    if (busy || unavailable) return;
    setBusy(true); setSnapshot(null); setError("");
    const args = { id: row.id, action, revision: row.revision, ...values };
    const signature = JSON.stringify(args);
    if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() };
    try {
      await changePartnership({ ...args, requestId: request.current.id });
      request.current = null; inviteId.current = null;
      if (alive.current) { setEdit(false); await load(); }
    } catch (e) {
      if (alive.current) { clear(); setError(message(e)); }
    } finally { if (alive.current) setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const percentage = partnershipPercentage(String(form.get("percentage") || ""));
      inviteId.current ??= crypto.randomUUID();
      await mutate(selection ? "revise" : "invite", selection || { id: inviteId.current, revision: 0 }, {
        ...(selection ? {} : { propertyId: Number(form.get("property")), partnerId: String(form.get("partner")) }),
        terms: String(form.get("terms")), reason: String(form.get("reason")), percentage,
      });
    } catch (e) { setError(message(e)); }
  }
  async function share() {
    if (!selection) return;
    const token = ++generation.current;
    setBusy(true); setSnapshot(null); setError("");
    try {
      const value = await partnershipRpc<PartnershipSnapshot>("crm_partnership_share", { p_id: selection.id });
      if (alive.current && token === generation.current) setSnapshot(value);
    } catch (e) { if (alive.current && token === generation.current) { clear(); setError(message(e)); } }
    finally { if (alive.current) setBusy(false); }
  }

  return <section className="crm-page" aria-label="Parcerias" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
    <header className="crm-page-heading"><h1>Parcerias</h1>
      <button className="crm-button secondary" type="button" title="Atualizar parcerias" aria-label="Atualizar parcerias" disabled={busy || loading} onClick={() => void load()}><RefreshCw size={18} /></button>
    </header>
    {error && <p role="alert">{error}</p>}
    {loading ? <p role="status">Carregando parcerias...</p> : !error && !unavailable && <>
      {!operations && <>
        <button className="crm-button" type="button" disabled={busy} onClick={() => { setSelection(null); setSnapshot(null); setHistory(null); setEdit(true); }}>Novo convite</button>
        {rows.length === 0 && <p>Nenhuma parceria.</p>}
        <ul>{rows.map(row => <li key={row.id}>
          <button className="crm-button secondary" type="button" disabled={busy} onClick={() => void detail(row)}>{propertyTitle(row.property_id)} | Captador: {brokerName(row.owner_id)} | Parceiro: {brokerName(row.partner_id)} | {statuses[row.status]} | Versao {row.version} / Revisao {row.revision}</button>
        </li>)}</ul>
        {rows.length === 200 && <p>Limite de 200 acordos atingido.</p>}
      </>}
      {selection && <section aria-label="Acordo selecionado">
        <h2>{propertyTitle(selection.property_id)}</h2>
        <p>Captador: {brokerName(selection.owner_id)}<br />Parceiro: {brokerName(selection.partner_id)}</p>
        <p>{selection.conditions.terms}</p>
        <p>Percentual do parceiro: {selection.conditions.partner_percentage === null ? "Nao negociado" : `${selection.conditions.partner_percentage}%`}</p>
        <p>{statuses[selection.status]} | Versao {selection.version} | Revisao {selection.revision}</p>
        {selection.status !== "revoked" && <div className="crm-heading-actions">
          <button className="crm-button" disabled={busy} onClick={() => void mutate(selection.owner_id === userId ? "approve" : "accept", selection)}>{actions[selection.owner_id === userId ? "approve" : "accept"]}</button>
          <button className="crm-button secondary" disabled={busy} onClick={() => { setSnapshot(null); setEdit(true); }}>Propor nova versao</button>
          <button className="crm-button secondary" disabled={busy} onClick={() => { if (window.confirm("Revogar esta parceria e encerrar novos acessos?")) void mutate("revoke", selection); }}>Revogar</button>
          {selection.status === "active" && <button className="crm-button" disabled={busy} onClick={() => void share()}>Consultar imovel autorizado</button>}
        </div>}
        {snapshot && <section aria-label="Imovel autorizado"><h3>{snapshot.title}</h3><p>{snapshot.location} | {snapshot.type} | {snapshot.price}</p>
          <dl>{Object.entries(snapshot.characteristics).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value ?? "-"}</dd></div>)}</dl>
          <button className="crm-button secondary" onClick={() => setSnapshot(null)}>Fechar imovel</button>
        </section>}
        {history && <details><summary>Historico do acordo</summary>
          <ol>{history.versions.map(v => <li key={v.version}>v{v.version}: {v.terms} | {v.reason} | {v.partner_percentage === null ? "Sem percentual" : `${v.partner_percentage}%`} | {brokerName(v.author_id)} | {v.created_at}</li>)}</ol>
          <ol>{history.events.map(e => <li key={e.id}>v{e.version} / r{e.revision}: {actions[e.action]} | {brokerName(e.actor_id)} | {e.created_at}</li>)}</ol>
        </details>}
      </section>}
      {edit && !operations && <form className="crm-form" key={selection?.id || "invite"} onSubmit={submit} style={{ display: "grid", gap: 12, maxWidth: 640 }}>
        <h2>{selection ? "Nova versao" : "Novo convite"}</h2>
        {!selection && <>
          <label>Imovel<select aria-label="Imovel" style={{ width: "100%", minWidth: 0 }} name="property" required defaultValue=""><option value="" disabled>Selecionar</option>{options.properties.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
          <label>Parceiro<select aria-label="Parceiro" style={{ width: "100%", minWidth: 0 }} name="partner" required defaultValue=""><option value="" disabled>Selecionar</option>{options.brokers.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        </>}
        <label>Condicoes<textarea aria-label="Condicoes" style={{ width: "100%", minWidth: 0 }} name="terms" required maxLength={2000} defaultValue={selection?.conditions.terms || ""} /></label>
        <label>Percentual do parceiro (opcional)<input aria-label="Percentual do parceiro (opcional)" style={{ width: "100%", minWidth: 0 }} name="percentage" inputMode="decimal" autoComplete="off" /></label>
        <label>Motivo<textarea aria-label="Motivo" style={{ width: "100%", minWidth: 0 }} name="reason" required maxLength={500} /></label>
        <div className="crm-heading-actions"><button className="crm-button" type="submit" disabled={busy}>{selection ? "Propor versao" : "Criar convite"}</button><button className="crm-button secondary" type="button" disabled={busy} onClick={() => setEdit(false)}>Cancelar</button></div>
      </form>}
      {operations && <section aria-label="Revisao financeira"><h2>Condicoes pendentes</h2>
        {!reviews.length && <p>Nenhuma revisao pendente.</p>}
        {reviews.map((row, index) => <article key={row.id}><h3>Acordo {index + 1}</h3><p>v{row.version} / r{row.revision} | {row.terms} | {row.partner_percentage}% | {row.reason}</p>
          <button className="crm-button" disabled={busy} onClick={() => { if (window.confirm("Aprovar as condicoes desta versao?")) void mutate("review", row); }}>Aprovar condicoes financeiras</button>
        </article>)}
      </section>}
    </>}
  </section>;
}

function message(error: unknown) { return error instanceof Error ? error.message : "Parcerias indisponiveis."; }
