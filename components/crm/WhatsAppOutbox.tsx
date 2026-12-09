"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ListPlus, RefreshCw, ShieldCheck } from "lucide-react";
import { supabase } from "@/lib/supabase";

type Snapshot = {
  pending_count: number;
  clients: { id: number; name: string }[];
  senders: { alias: string; scope: string; templates: Record<string, Record<string, number>> }[];
  items: { id: string; client_id: number; alias: string; template: string; state: string }[];
};
const labels: Record<string, string> = { pending: "Pendente", processing: "Em processamento", sent: "Aceita pelo provedor (entrega nao confirmada)", failed: "Falhou", unknown: "Resultado desconhecido: revisao manual" };
export function WhatsAppOutbox() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [client, setClient] = useState("");
  const [alias, setAlias] = useState("");
  const [templateKey, setTemplateKey] = useState("");
  const [params, setParams] = useState<string[]>([]);
  const [evidence, setEvidence] = useState("");
  const [consent, setConsent] = useState(false);
  const pending = useRef<{ request_id: string; payload: unknown; serialized: string } | null>(null);
  const read = useCallback(async (): Promise<Snapshot> => {
    const { data: snapshot, error } = await supabase.rpc("crm_whatsapp_read");
    if (error || !snapshot || !Number.isSafeInteger(snapshot.pending_count) || snapshot.pending_count < 0 ||
      !Array.isArray(snapshot.clients) || !Array.isArray(snapshot.senders) || !Array.isArray(snapshot.items)) {
      throw Error("Fila interna indisponivel. Contagem indisponivel.");
    }
    return {
      pending_count: snapshot.pending_count, clients: snapshot.clients, items: snapshot.items,
      senders: snapshot.senders.map((sender: Snapshot["senders"][number]) => ({ alias: sender.alias, scope: sender.scope, templates: sender.templates })),
    };
  }, []);
  const refresh = useCallback(async () => {
    try { setData(await read()); setError(""); } catch { setData(null); setError("Fila interna indisponivel. Contagem indisponivel."); }
  }, [read]);
  useEffect(() => {
    let cancelled = false;
    void read().then(snapshot => { if (!cancelled) { setData(snapshot); setError(""); } }, () => {
      if (!cancelled) { setData(null); setError("Fila interna indisponivel. Contagem indisponivel."); }
    });
    return () => { cancelled = true; };
  }, [read]);
  const sender = data?.senders.find(s => s.alias === alias);
  const options = Object.entries(sender?.templates || {}).flatMap(([name, languages]) => Object.entries(languages).filter(([, count]) => Number.isInteger(count) && count >= 0 && count <= 20).map(([language, count]) => ({ key: `${name}:${language}`, name, language, count })));
  const selected = options.find(o => o.key === templateKey);
  async function command(action: "consent" | "enqueue") {
    const payload = action === "consent" ? { action, client_id: Number(client), alias, granted: consent, evidence } :
      { action, client_id: Number(client), alias, template: selected?.name, language: selected?.language, params };
    const serialized = JSON.stringify(payload);
    if (!pending.current || pending.current.serialized !== serialized) pending.current = { request_id: crypto.randomUUID(), payload, serialized };
    setBusy(true);
    try {
      const result = await supabase.rpc("crm_whatsapp_command", { p_request: pending.current.request_id, p_payload: pending.current.payload });
      if (result.error || !result.data) throw Error("unconfirmed");
      pending.current = null;
      await refresh();
    }
    catch { setError("Operacao nao confirmada pelo backend. Atualize antes de prosseguir."); }
    finally { setBusy(false); }
  }
  return <section aria-label="Fila WhatsApp">
    <h2>WhatsApp</h2>
    <button className="crm-button" title="Atualizar fila" aria-label="Atualizar fila" disabled={busy} onClick={() => void refresh()}><RefreshCw size={16} /></button>
    {error && <p role="alert">{error}</p>}
    <p>Fila interna. Envio externo nao verificado / bloqueado.</p>
    <p role="status">{!data ? "Contagem indisponivel" : `Pendentes: ${data.pending_count}`}</p>
    {data && <>
      <label>Cliente<select value={client} onChange={e => { setClient(e.target.value); setConsent(false); setEvidence(""); }}><option value="">Selecionar</option>{data.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Remetente<select value={alias} onChange={e => { setAlias(e.target.value); setTemplateKey(""); setParams([]); setConsent(false); }}><option value="">Selecionar</option>{data.senders.map(s => <option key={s.alias} value={s.alias}>{s.alias} ({s.scope})</option>)}</select></label>
      <label><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />Consentimento explicito obtido</label>
      <label>Referencia do consentimento<input maxLength={300} value={evidence} onChange={e => setEvidence(e.target.value)} /></label>
      <button className="crm-button" disabled={busy || !client || !alias || evidence.trim().length < 3} onClick={() => void command("consent")}><ShieldCheck size={16} />Salvar consentimento</button>
      <label>Modelo<select value={templateKey} onChange={e => { setTemplateKey(e.target.value); const o = options.find(o => o.key === e.target.value); setParams(Array(o?.count || 0).fill("")); }}><option value="">Selecionar</option>{options.map(o => <option key={o.key} value={o.key}>{o.name} ({o.language})</option>)}</select></label>
      {params.map((p, index) => <label key={index}>Parametro {index + 1}<input maxLength={500} value={p} onChange={e => setParams(values => values.map((v, i) => i === index ? e.target.value : v))} /></label>)}
      <button className="crm-button" disabled={busy || !client || !alias || !selected} onClick={() => void command("enqueue")}><ListPlus size={16} />Adicionar a fila</button>
      <ul>{data.items.map(item => <li key={item.id}>{item.alias}: {item.template} - {labels[item.state] || "Estado nao reconhecido"}</li>)}</ul>
    </>}
  </section>;
}
export default WhatsAppOutbox;
