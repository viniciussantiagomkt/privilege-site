"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ListPlus, RefreshCw, ShieldCheck } from "lucide-react";
import { supabase } from "@/lib/supabase";

type Snapshot = {
  blocked: boolean; connected: boolean; pending_count: number | null;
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
  const api = useCallback(async (command?: { request_id: string; payload: unknown }) => {
    const session = await supabase.auth.getSession();
    const token = session.data.session?.access_token;
    if (!token) throw Error("Sessao indisponivel.");
    const response = await fetch("/api/integrations/whatsapp/dispatch", { method: command ? "POST" : "GET", cache: "no-store",
      headers: { Authorization: `Bearer ${token}`, ...(command ? { "Content-Type": "application/json" } : {}) },
      ...(command ? { body: JSON.stringify(command) } : {}) });
    const body = await response.json();
    if (!response.ok) throw Error(body.error === "integration_disabled" ? "Integracao desativada. Contagem indisponivel." : "Operacao nao confirmada pelo backend. Atualize antes de prosseguir.");
    return body;
  }, []);
  const refresh = useCallback(async () => {
    try { setData(await api()); setError(""); } catch (e) { setData(null); setError((e as Error).message); }
  }, [api]);
  useEffect(() => {
    let cancelled = false;
    void api().then(snapshot => { if (!cancelled) { setData(snapshot); setError(""); } }, e => {
      if (!cancelled) { setData(null); setError((e as Error).message); }
    });
    return () => { cancelled = true; };
  }, [api]);
  const sender = data?.senders.find(s => s.alias === alias);
  const options = Object.entries(sender?.templates || {}).flatMap(([name, languages]) => Object.entries(languages).filter(([, count]) => Number.isInteger(count) && count >= 0 && count <= 20).map(([language, count]) => ({ key: `${name}:${language}`, name, language, count })));
  const selected = options.find(o => o.key === templateKey);
  async function command(action: "consent" | "enqueue") {
    const payload = action === "consent" ? { action, client_id: Number(client), alias, granted: consent, evidence } :
      { action, client_id: Number(client), alias, template: selected?.name, language: selected?.language, params };
    const serialized = JSON.stringify(payload);
    if (!pending.current || pending.current.serialized !== serialized) pending.current = { request_id: crypto.randomUUID(), payload, serialized };
    setBusy(true);
    try { await api(pending.current); pending.current = null; await refresh(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <section aria-label="Fila WhatsApp">
    <h2>WhatsApp</h2>
    <button className="crm-button" title="Atualizar fila" aria-label="Atualizar fila" disabled={busy} onClick={() => void refresh()}><RefreshCw size={16} /></button>
    {error && <p role="alert">{error}</p>}
    <p role="status">{!data ? "Fila indisponivel" : !data.connected ? `Envio bloqueado. Pendentes: ${data.pending_count ?? "indisponivel"}` : `Pendentes: ${data.pending_count}`}</p>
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
