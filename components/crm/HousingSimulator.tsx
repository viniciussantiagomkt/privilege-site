"use client";
import { useEffect, useRef, useState } from "react";
import { Calculator, Download, Printer, RefreshCw, Save, Share2, ShieldOff } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { estimateMoney } from "@/lib/crm/commission-estimate";
import { HOUSING_NOTICE, housingCalculate, housingRead, housingSave, housingShare, housingRevoke,
  type HousingInput, type HousingRecord, type HousingHistory } from "@/lib/crm/housing-simulator";
import { useWorkspace } from "./Workspace";
import { Button, Panel } from "./UI";

/** Parent mounts in fechamento and loads existing clients/properties in Workspace.
 * No localStorage or synthetic success: missing RPCs leave persistence blocked.
 * Parent owns navigation/local-adapter allowlist. No public route is registered.
 */
export function HousingSimulator() {
  const ctx = useWorkspace();
  if (!ctx.userId || ctx.errors.session) return <Panel title="Simulador habitacional"><p role="alert">Sessao indisponivel.</p></Panel>;
  return <HousingSession key={`${ctx.userId}:${ctx.role}`} />;
}
function HousingSession() {
  const ctx = useWorkspace();
  const [client, setClient] = useState("");
  const clients = ctx.data.clients.filter(c => c.broker_id === ctx.userId);
  const blocked = ctx.loading || !!ctx.errors.clients || !!ctx.errors.properties;
  return <div className="crm-commerce"><Panel title="Simulador habitacional">
    <p>{HOUSING_NOTICE}</p>
    {blocked && <p role="alert">Carteira indisponivel ou carregando.</p>}
    <label>Cliente <select disabled={blocked} value={client} onChange={e => setClient(e.target.value)}>
      <option value="">Selecionar</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select></label>
    {!blocked && clients.some(c => String(c.id) === client) && <ClientSimulator key={client} clientId={Number(client)} />}
  </Panel></div>;
}
function ClientSimulator({ clientId }: { clientId: number }) {
  const ctx = useWorkspace();
  const properties = ctx.data.properties.filter(p => p.owner_id === ctx.userId || p.broker_id === ctx.userId);
  const [history, setHistory] = useState<HousingHistory | null>(null);
  const [scenarios, setScenarios] = useState<(HousingRecord | null)[]>([null, null]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [optIn, setOptIn] = useState(false);
  const [hours, setHours] = useState(24);
  const [capability, setCapability] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const alive = useRef(true);
  const pending = useRef<{ record: HousingRecord; revision: number; request: string } | null>(null);
  useEffect(() => {
    alive.current = true;
    housingRead(supabase, clientId).then(h => { if (alive.current) setHistory(h); })
      .catch(e => { if (alive.current) setError(e.message); });
    return () => { alive.current = false; };
  }, [clientId]);
  async function action(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await work(); } catch (e) { if (alive.current) setError((e as Error).message); }
    finally { if (alive.current) setBusy(false); }
  }
  async function save(record: HousingRecord, retry = false) {
    if (!history) return;
    if (!retry) pending.current = { record, revision: history.revision, request: crypto.randomUUID() };
    const p = pending.current;
    if (!p) return;
    await action(async () => {
      const saved = await housingSave(supabase, clientId, p.record.property_id, p.revision, p.record.input, p.request);
      // Read may fail after commit; retry keeps the same idempotency key.
      const h = await housingRead(supabase, clientId);
      if (alive.current) {
        pending.current = null; setHistory(h); setSelected(saved.revision);
        setScenarios(rows => rows.map(r => r === p.record ? saved : r));
      }
    });
  }
  function printSummary(record: HousingRecord) {
    const frame = document.createElement("iframe");
    frame.title = "Apresentacao da estimativa"; frame.style.position = "fixed"; frame.style.width = "1px"; frame.style.height = "1px";
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    if (!doc) { frame.remove(); return; }
    const heading = doc.createElement("h1"); heading.textContent = "Estimativa habitacional";
    const text = doc.createElement("pre"); text.style.whiteSpace = "pre-wrap";
    text.textContent = summary(record);
    doc.body.append(heading, text);
    frame.contentWindow?.focus(); frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  }
  function summary(r: HousingRecord) {
    const s = r.result;
    return `${HOUSING_NOTICE}\n${s.version} | ${r.input.system} | ${r.input.months} meses\nTaxa informada: ${r.input.rate}% (${r.input.rate_period})\nTaxa mensal equivalente: ${Number(s.monthly_rate) * 100}%\nPrincipal: ${estimateMoney(s.principal)}\nPrimeira: ${estimateMoney(s.schedule[0].payment)}\nUltima: ${estimateMoney(s.schedule.at(-1)!.payment)}\nTotal: ${estimateMoney(s.total_paid)}\nSem nome, renda ou identificadores de cliente. ${r.revision ? `Versao persistida ${r.revision}` : "Previa nao salva"}`;
  }
  return <section className="min-w-0 space-y-4">
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Processando...</p>}
    {!history && <p role="status">Persistencia ainda nao confirmada. Gravacao bloqueada.</p>}
    <Button secondary disabled={busy} onClick={() => void action(async () => {
      const h = await housingRead(supabase, clientId); if (alive.current) { setHistory(h); pending.current = null; }
    })}><RefreshCw size={16} /> Atualizar historico</Button>
    {pending.current && <Button disabled={busy} onClick={() => void save(pending.current!.record, true)}><RefreshCw size={16} /> Repetir gravacao pendente</Button>}
    <form onSubmit={e => {
      e.preventDefault(); setError(""); const f = new FormData(e.currentTarget);
      try {
        const base = { property_value: String(f.get("value")), family_income: String(f.get("income")), downpayment: String(f.get("down")), fgts: String(f.get("fgts")), subsidy: f.has("known") ? String(f.get("subsidy")) : null };
        const rows = ["A", "B"].map(slot => {
          const input: HousingInput = { ...base, rate: String(f.get(`rate${slot}`)), rate_period: f.get(`period${slot}`) as HousingInput["rate_period"], months: Number(f.get(`months${slot}`)), system: f.get(`system${slot}`) as HousingInput["system"] };
          return { revision: 0, created_at: new Date().toISOString(), property_id: Number(f.get("property")), input, result: housingCalculate(input) };
        });
        setScenarios(rows);
      } catch (err) { setScenarios([]); setError((err as Error).message); }
    }}>
      <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
        <legend>Hipoteses informadas pelo corretor</legend>
        <label>Imovel <select name="property" required defaultValue=""><option value="" disabled>Selecionar</option>{properties.map(p => <option value={p.id} key={p.id}>{p.title}</option>)}</select></label>
        {[["value", "Valor do imovel", ""], ["income", "Renda familiar mensal", ""], ["down", "Entrada", "0"], ["fgts", "FGTS estimado", "0"], ["subsidy", "Subsidio estimado", "0"]].map(([name, label, value]) =>
          <label key={name}>{label} (R$)<input className="w-full min-w-0" name={name} inputMode="decimal" required defaultValue={value} /></label>)}
        <label><input type="checkbox" name="known" /> Subsidio informado explicitamente (inclusive zero)</label>
        {["A", "B"].map(slot => <fieldset key={slot} className="min-w-0 space-y-2">
          <legend>Cenario {slot}</legend>
          <label>Juros (%)<input className="w-full" name={`rate${slot}`} required inputMode="decimal" /></label>
          <label>Taxa <select name={`period${slot}`}><option value="annual_effective">Anual efetiva</option><option value="monthly">Mensal efetiva</option></select></label>
          <label>Prazo (meses)<input className="w-full" type="number" min={1} max={600} step={1} name={`months${slot}`} required /></label>
          <label>Sistema <select name={`system${slot}`} defaultValue={slot === "A" ? "SAC" : "PRICE"}><option>SAC</option><option>PRICE</option></select></label>
        </fieldset>)}
        <Button type="submit"><Calculator size={16} /> Comparar estimativas</Button>
      </fieldset>
    </form>
    <div className="grid min-w-0 gap-4 md:grid-cols-2">{scenarios.map((r, i) => r && <article key={i} className="min-w-0 border p-3 rounded">
      <h3>Cenario {i === 0 ? "A" : "B"} · {r.input.system}</h3>
      <p>{r.revision ? `Versao salva ${r.revision}` : "Previa nao salva"}</p>
      <p>{r.input.months} meses · {r.input.rate}% {r.input.rate_period === "monthly" ? "ao mes" : "ao ano (efetiva)"}</p>
      <dl><dt>Principal</dt><dd>{estimateMoney(r.result.principal)}</dd><dt>Primeira / ultima</dt><dd>{estimateMoney(r.result.schedule[0].payment)} / {estimateMoney(r.result.schedule.at(-1)!.payment)}</dd>
        <dt>Juros / total</dt><dd>{estimateMoney(r.result.total_interest)} / {estimateMoney(r.result.total_paid)}</dd><dt>Comprometimento maximo estimado</dt><dd>{r.result.commitment_percent.toFixed(2)}%</dd></dl>
      <details><summary>Hipoteses registradas</summary><dl>
        <dt>Valor do imovel (R$)</dt><dd>{r.input.property_value}</dd><dt>Renda familiar (R$)</dt><dd>{r.input.family_income}</dd>
        <dt>Entrada / FGTS / subsidio informados (R$)</dt><dd>{r.input.downpayment} / {r.input.fgts} / {r.input.subsidy ?? "Desconhecido"}</dd>
        <dt>Taxa mensal equivalente</dt><dd>{(Number(r.result.monthly_rate) * 100).toFixed(8)}%</dd>
      </dl></details>
      <Button disabled={busy || !history || !!pending.current || !!r.revision} onClick={() => void save(r)}><Save size={16} /> Salvar versao</Button>
      <Button secondary onClick={() => printSummary(r)}><Printer size={16} /> Imprimir apresentacao</Button>
      <Button secondary onClick={() => {
        const url = URL.createObjectURL(new Blob([summary(r)], { type: "text/plain;charset=utf-8" }));
        const link = document.createElement("a"); link.href = url; link.download = "estimativa-habitacional.txt"; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}><Download size={16} /> Resumo interno</Button>
      <details><summary>Parcelas ({r.result.schedule.length})</summary><div className="max-h-80 overflow-auto"><table><thead><tr><th>Mes</th><th>Parcela</th><th>Juros</th><th>Amortizacao</th><th>Saldo</th></tr></thead><tbody>{r.result.schedule.map(s => <tr key={s.month}><td>{s.month}</td>{[s.payment, s.interest, s.amortization, s.balance].map((n, j) => <td key={j}>{estimateMoney(n)}</td>)}</tr>)}</tbody></table></div></details>
    </article>)}</div>
    <h3>Historico persistido</h3>
    {history?.history.map(r => <div key={r.revision} className="flex flex-wrap items-center gap-2">
      <label><input type="radio" name="shareRevision" checked={selected === r.revision} onChange={() => { setSelected(r.revision); setCapability(""); }} /> Versao {r.revision} · {new Date(r.created_at).toLocaleString("pt-BR")} · {r.input.system}</label>
      {[0, 1].map(slot => <Button secondary key={slot} onClick={() => setScenarios(rows => { const next = [...rows]; next[slot] = r; return next; })}>Comparar {slot === 0 ? "A" : "B"}</Button>)}
    </div>)}
    {history && history.history.length >= 20 && <Button secondary disabled={busy} onClick={() => void action(async () => {
      const h = await housingRead(supabase, clientId, history.history.at(-1)!.revision);
      if (alive.current) setHistory({ revision: h.revision, history: [...history.history, ...h.history] });
    })}><RefreshCw size={16} /> Historico anterior</Button>}
    <fieldset disabled={busy || selected === null} className="flex flex-wrap gap-3">
      <legend>Apresentacao compartilhavel</legend>
      <label><input type="checkbox" checked={optIn} onChange={e => setOptIn(e.target.checked)} /> Autorizo gerar capacidade sem nome, renda ou dados pessoais</label>
      <label>Validade (horas)<input type="number" min={1} max={168} value={hours} onChange={e => setHours(Number(e.target.value))} /></label>
      <Button disabled={!optIn} onClick={() => void action(async () => {
        const share = await housingShare(supabase, clientId, selected!, optIn, hours);
        if (alive.current) setCapability(`${window.location.origin}/simulacao#${share.token}\nExpira: ${share.expires_at}`);
      })}><Share2 size={16} /> Gerar capacidade</Button>
      <Button secondary onClick={() => void action(async () => { await housingRevoke(supabase, clientId, selected!); if (alive.current) setCapability("Capacidades desta versao revogadas."); })}><ShieldOff size={16} /> Revogar versao</Button>
    </fieldset>
    {capability && <output className="block break-all whitespace-pre-wrap">{capability}{/^https?:\/\/[^\s]+\/simulacao#[a-f0-9]{64}\n/.test(capability) && <a className="block underline" href={capability.split("\n")[0]} target="_blank" rel="noopener noreferrer">Abrir apresentacao</a>}</output>}
  </section>;
}
