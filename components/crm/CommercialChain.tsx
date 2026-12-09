"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link2, Unlink, RefreshCw } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useWorkspace } from "./Workspace";
import { chainRequest, commandCommercialChain, CommercialChainError, loadCommercialChain, type ChainCommand, type ChainSnapshot } from "@/lib/crm/commercial-chain";

export function CommercialChain() {
  const { userId, role } = useWorkspace();
  return <ChainPanel key={`${userId}:${role}`} ownerId={userId} />;
}
function ChainPanel({ ownerId }: { ownerId: string }) {
  const [data, setData] = useState<ChainSnapshot | null>(null);
  const [proposal, setProposal] = useState("");
  const [lead, setLead] = useState("");
  const [sale, setSale] = useState("");
  const [negotiation, setNegotiation] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [conflict, setConflict] = useState(false);
  const generation = useRef(0);
  const alive = useRef(true);
  const lock = useRef(false);
  const pending = useRef<{ body: string; id: string } | null>(null);
  const refresh = useCallback(async () => {
    const seq = ++generation.current;
    setLoading(true); setData(null); setError("");
    try {
      const next = await loadCommercialChain(supabase, proposal ? Number(proposal) : null);
      if (!alive.current || seq !== generation.current) return;
      if (next.owner_id !== ownerId) throw new Error("Sessao alterada. Dados descartados.");
      setData(next); setConflict(false);
      setLead(next.chain?.lead_id ? String(next.chain.lead_id) : "");
      setSale(next.chain?.sale_id ? String(next.chain.sale_id) : "");
      setNegotiation(next.chain?.negotiation_id ? String(next.chain.negotiation_id) : "");
    } catch (e) { if (alive.current && seq === generation.current) setError(e instanceof Error ? e.message : "Falha ao carregar."); }
    finally { if (alive.current && seq === generation.current) setLoading(false); }
  }, [ownerId, proposal]);
  useEffect(() => {
    const requests = generation;
    alive.current = true;
    const frame = requestAnimationFrame(() => { void refresh(); });
    return () => { cancelAnimationFrame(frame); alive.current = false; requests.current++; };
  }, [refresh]);
  const selected = data?.proposals.find(p => p.id === Number(proposal));
  const selectedSale = data?.sales.find(s => s.id === Number(sale));
  const selectedNegotiation = data?.negotiations.find(n => n.id === Number(negotiation));
  const disabled = busy || loading || conflict || !data;
  async function command(action: "link" | "unlink") {
    if (lock.current || disabled || !selected || !reason.trim()) return;
    const body: ChainCommand = {
      action, proposal_id: selected.id, proposal_revision: selected.workflow_revision,
      expected_revision: data?.chain?.revision ?? 0, reason: reason.trim(),
      ...(action === "link" ? { lead_id: Number(lead), sale_id: sale ? Number(sale) : null,
        negotiation_id: negotiation ? Number(negotiation) : null, sale_revision: selectedSale?.revision ?? null,
        negotiation_revision: selectedNegotiation?.workflow_revision ?? null } : {}),
    };
    lock.current = true; setBusy(true); setError("");
    pending.current = chainRequest(pending.current, body);
    try {
      await commandCommercialChain(supabase, pending.current.id, body);
      if (!alive.current) return;
      pending.current = null; setReason(""); await refresh();
    } catch (e) {
      if (!alive.current) return;
      setError(e instanceof Error ? e.message : "Falha ao salvar. Confirme novamente para tentar.");
      if (e instanceof CommercialChainError && e.code === "PT409") setConflict(true);
      if (e instanceof CommercialChainError && e.code === "42501") setData(null);
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  const stale = data?.chain && selected && (data.chain.proposal_revision !== selected.workflow_revision
    || (data.chain.sale_id !== null && data.sales.find(s => s.id === data.chain?.sale_id)?.revision !== data.chain.sale_revision)
    || (data.chain.negotiation_id !== null && data.negotiations.find(n => n.id === data.chain?.negotiation_id)?.workflow_revision !== data.chain.negotiation_revision));
  return <section className="crm-panel crm-commerce" aria-label="Cadeia comercial" aria-busy={busy || loading}>
    <div className="crm-panel-head"><h2>Cadeia comercial</h2><button type="button" title="Recarregar" aria-label="Recarregar cadeia comercial" disabled={busy} onClick={() => void refresh()}><RefreshCw size={18} /></button></div>
    {error && <p role="alert">{error}</p>}
    {loading && <p role="status">Carregando registros...</p>}
    {data && <>
      <p>Vendas confirmadas com vinculo vigente: {data.financial.confirmed_linked_sales}. Custos ausentes; ROI indisponivel.</p>
      {Object.entries(data.coverage).some(([, c]) => c.truncated) && <p role="status">Selecao parcial da carteira: ate 100 registros por lista. Historico limitado aos 100 eventos mais recentes.</p>}
      <label>Proposta<select value={proposal} disabled={disabled} onChange={e => { setData(null); setProposal(e.target.value); setReason(""); }}><option value="">Selecionar</option>{data.proposals.map(p => <option key={p.id} value={p.id}>#{p.id} - cliente #{p.client_id} - imovel #{p.property_id} - {p.status}</option>)}</select></label>
      {selected && <>
        {!data.chain?.lead_id && <p role="status">Proposta sem origem comercial vinculada. Nenhuma conversao atribuida.</p>}
        {stale && <p role="alert">Vinculo desatualizado. Fora dos indicadores financeiros ate nova validacao.</p>}
        {data.chain?.lead_id && !data.leads.some(l => l.id === data.chain?.lead_id) && <p role="alert">Lead vinculado fora da selecao disponivel. Vinculo sujeito a nova verificacao de carteira.</p>}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 12 }}>
          <label>Lead<select value={lead} disabled={disabled} onChange={e => setLead(e.target.value)}><option value="">Selecionar</option>{data.leads.map(l => <option key={l.id} value={l.id}>#{l.id} - {l.name}</option>)}</select></label>
          <label>Negociacao<select value={negotiation} disabled={disabled} onChange={e => setNegotiation(e.target.value)}><option value="">Sem negociacao</option>{data.negotiations.filter(n => n.proposal_id === selected.id && !n.workflow_archived_at).map(n => <option key={n.id} value={n.id}>#{n.id} - revisao {n.workflow_revision}</option>)}</select></label>
          <label>Venda<select value={sale} disabled={disabled || selected.status !== "aceita"} onChange={e => setSale(e.target.value)}><option value="">Sem venda</option>{data.sales.filter(s => s.client_id === selected.client_id && s.property_id === selected.property_id).map(s => <option key={s.id} value={s.id}>#{s.id} - revisao {s.revision}</option>)}</select></label>
        </div>
        {selected.status !== "aceita" && <p>Venda pendente de proposta aceita.</p>}
        <label>Motivo<textarea value={reason} maxLength={500} disabled={disabled} onChange={e => setReason(e.target.value)} /></label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
          <button type="button" disabled={disabled || !data.leads.some(l => l.id === Number(lead)) || !reason.trim() || !!selected.workflow_archived_at || (!!sale && (!selectedSale || selected.status !== "aceita")) || (!!negotiation && !selectedNegotiation)} onClick={() => void command("link")}><Link2 size={16} />Vincular</button>
          <button type="button" disabled={disabled || !data.chain?.lead_id || !reason.trim()} onClick={() => void command("unlink")}><Unlink size={16} />Desvincular</button>
        </div>
        <h3>Historico de vinculos</h3>
        {!data.events.length && <p>Nenhum vinculo registrado.</p>}
        <ol>{data.events.map(e => <li key={e.id}><time>{new Date(e.created_at).toLocaleString("pt-BR")}</time> - r{e.revision} - {e.action === "link" ? "Vinculado" : "Desvinculado"}: {e.reason}<div>Antes: lead #{e.before_data?.lead_id ?? "-"}; negociacao #{e.before_data?.negotiation_id ?? "-"}; venda #{e.before_data?.sale_id ?? "-"}.</div><div>Depois: lead #{e.after_data.lead_id ?? "-"}; negociacao #{e.after_data.negotiation_id ?? "-"}; venda #{e.after_data.sale_id ?? "-"}; proposta r{e.after_data.proposal_revision}</div></li>)}</ol>
      </>}
      {!data.proposals.length && <p>Nenhuma proposta elegivel na sua carteira.</p>}
    </>}
  </section>;
}
