"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Plus, RefreshCw, Save, Trash2, ArrowLeft, ArrowRight } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { commissionBalance, commissionCents, commissionMoney, commissionProgress, readSaleCommissions,
  writeSaleCommission, CommissionRpcError, type CommissionCommand, type SaleCommission } from "@/lib/crm/sale-commissions";
import { useWorkspace } from "./Workspace";
import { Button } from "./UI";

const labels: Record<string, string> = { forecast: "Prevista", approved: "Aprovada", received: "Recebida",
  payment_recorded: "Pagamento registrado", cancelled: "Cancelada", receipt: "Recebimento manual",
  payment: "Pagamento manual", reversal: "Estorno", reverse: "Estornar", approve: "Aprovar", cancel: "Cancelar" };
const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: 12 };
const input = { width: "100%", minWidth: 0, boxSizing: "border-box" as const };
type OwnSale = { id: string; revision: number; property_id: string };
type Agreement = { id: string; version: number; property_id: string; percentage: string };

export function SaleCommissions() {
  const { userId, role } = useWorkspace();
  return userId ? <CommissionLedger key={`${userId}:${role}`} userId={userId} role={role} /> : null;
}

function CommissionLedger({ userId, role }: { userId: string; role: string }) {
  const [rows, setRows] = useState<SaleCommission[]>([]);
  const [sales, setSales] = useState<OwnSale[]>([]);
  const [selected, setSelected] = useState<SaleCommission | null>(null);
  const [before, setBefore] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [more, setMore] = useState(false);
  const [saleLimit, setSaleLimit] = useState(false);
  const [salesError, setSalesError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [editor, setEditor] = useState<"create" | "revise" | null>(null);
  const [pending, setPending] = useState<{ id: string; command: CommissionCommand } | null>(null);
  const running = useRef(false);
  const generation = useRef(0);
  const controller = role === "admin" || role === "manager";

  useEffect(() => {
    let alive = true;
    void Promise.resolve(supabase.from("sales").select("id,revision,property_id").eq("broker_id", userId).order("id", { ascending: false }).limit(101))
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) { setSales([]); setSalesError("Vendas proprias indisponiveis; novas previsoes bloqueadas."); return; }
        setSalesError("");
        setSaleLimit((data?.length || 0) > 100);
        setSales((data || []).slice(0, 100).filter(s => Number.isSafeInteger(s.id) && Number.isSafeInteger(s.revision))
          .map(s => ({ id: String(s.id), revision: s.revision, property_id: String(s.property_id) })));
      }).catch(() => { if (alive) { setSales([]); setSalesError("Falha ao carregar vendas proprias."); } });
    return () => { alive = false; };
  }, [userId, refresh]);

  useEffect(() => {
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);

  useEffect(() => {
    let active = true;
    const token = ++generation.current;
    void readSaleCommissions(supabase, null, before).then(result => {
      if (active && token === generation.current) { setRows(result.rows); setMore(result.hasMore); }
    }).catch(e => { if (active && token === generation.current) setError(String(e.message)); })
      .finally(() => { if (active && token === generation.current) setLoading(false); });
    return () => { active = false; };
  }, [before, userId, refresh]);

  function page(cursor: string | null) {
    generation.current++; setLoading(true); setError(""); setRows([]); setSelected(null); setEditor(null);
    setBefore(cursor); setRefresh(r => r + 1);
  }

  async function open(id: string) {
    const token = ++generation.current;
    setLoading(true); setError(""); setSelected(null); setEditor(null);
    try {
      const result = await readSaleCommissions(supabase, id);
      if (token === generation.current) setSelected(result.rows[0]);
    } catch (e) { if (token === generation.current) setError(e instanceof Error ? e.message : "Falha na leitura."); }
    finally { if (token === generation.current) setLoading(false); }
  }

  async function save(command?: CommissionCommand) {
    if (running.current) return;
    const intent = pending || (command ? { id: crypto.randomUUID(), command } : null);
    if (!intent) return;
    running.current = true; setBusy(true); setError(""); setMessage(""); setPending(intent);
    try {
      const receipt = await writeSaleCommission(supabase, intent.id, intent.command);
      setPending(null); setEditor(null); setMessage(`Registro confirmado, revisao ${receipt.revision}.`);
      await open(receipt.id);
    } catch (e) {
      // A transport error is not evidence of rollback. Keep the exact intent for replay.
      if (e instanceof CommissionRpcError && e.rolledBack) {
        setPending(null); setSelected(null); setEditor(null);
        setError(`${e.message} Operacao recusada; nenhum registro aplicado. Reabra o registro atualizado.`);
      } else setError(`${e instanceof Error ? e.message : "Falha de comunicacao."} Resultado nao confirmado nesta tela.`);
    } finally { running.current = false; setBusy(false); }
  }

  const disabled = loading || busy || !!pending || !!error;
  return <section aria-label="Comissoes de vendas" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
    <h2>Comissoes de vendas</h2>
    <p>BRL · Recebimentos e pagamentos manuais</p>
    {loading && <p role="status">Carregando registros...</p>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {pending && <Button disabled={busy} onClick={() => void save()}><RefreshCw size={16} />Repetir mesmo registro</Button>}
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <Button secondary disabled={loading || busy || !!pending} onClick={() => page(null)}><RefreshCw size={16} />Atualizar lista</Button>
      <Button disabled={disabled || !sales.length} onClick={() => { setEditor("create"); setSelected(null); }}><Plus size={16} />Nova previsao</Button>
      {selected && <Button secondary disabled={disabled} onClick={() => void open(selected.id)}><RefreshCw size={16} />Atualizar</Button>}
      {selected && <Button secondary disabled={disabled} onClick={() => page(null)}><ArrowLeft size={16} />Lista</Button>}
    </div>
    {saleLimit && <p>Selecao: 100 vendas proprias mais recentes.</p>}
    {salesError && <p role="alert">{salesError}</p>}
    {!sales.length && !loading && !salesError && <p>Sem vendas proprias disponiveis para nova previsao.</p>}
    {!loading && !error && !selected && !editor && <>
      {!rows.length && <p>Nenhuma comissao nesta pagina.</p>}
      {rows.map(row => <div key={row.id} style={{ borderBottom: "1px solid #cbd5ce", paddingBlock: 12, ...grid }}>
        <span>Venda #{row.sale_id} · {commissionMoney(row.total_cents)} · {labels[row.status]}</span>
        <Button secondary disabled={disabled} onClick={() => void open(row.id)}>Abrir registro</Button>
      </div>)}
      <div style={{ display: "flex", gap: 8 }}>
        {before && <Button secondary disabled={disabled} onClick={() => page(null)}><ArrowLeft size={16} />Inicio</Button>}
        {more && <Button secondary disabled={disabled} onClick={() => page(rows[rows.length - 1].id)}>Proximos<ArrowRight size={16} /></Button>}
      </div>
    </>}
    {editor && <TermsEditor key={`${editor}:${selected?.id || "new"}`} ledger={editor === "revise" ? selected : null}
      sales={sales} disabled={disabled} onSave={c => void save(c)} onClose={() => setEditor(null)} />}
    {!loading && !error && selected && !editor && <>
      <h3>Venda #{selected.sale_id} · {labels[commissionProgress(selected)]}</h3>
      <p>Revisao {selected.revision} · Venda revisao {selected.sale_revision} · {commissionMoney(selected.total_cents)}</p>
      {selected.partnership_id && <p>Acordo {selected.partnership_id} · versao {selected.partnership_version} · Cota da contraparte {selected.partner_percentage}%</p>}
      <p>Recebido: {commissionMoney(commissionBalance(selected).received)} · Pagamento registrado: {commissionMoney(commissionBalance(selected).paid)}</p>
      {selected.installments.map(i => {
        const b = commissionBalance(selected, i.id);
        return <div key={i.id} style={{ borderBottom: "1px solid #cbd5ce", paddingBlock: 8 }}>
          Parcela {i.ordinal} · {i.due_date} · {commissionMoney(i.cents)} · Recebido {commissionMoney(b.received)} · Pago {commissionMoney(b.paid)}
          {i.shares.map(s => <p key={s.beneficiary_id}>Beneficiario {s.beneficiary_id === userId ? "Voce" : s.beneficiary_id} · Direito {commissionMoney(s.cents)} · Recebido {commissionMoney(commissionBalance(selected, i.id, s.beneficiary_id).received)} · Pago {commissionMoney(commissionBalance(selected, i.id, s.beneficiary_id).paid)}</p>)}
        </div>;
      })}
      {selected.status !== "cancelled" && <>
        {selected.owner_id === userId && <Button secondary disabled={disabled} onClick={() => setEditor("revise")}>Revisar condicoes</Button>}
        <MovementEditor ledger={selected} controller={controller} userId={userId} disabled={disabled} onSave={c => void save(c)} />
      </>}
      <h3>Movimentos</h3>
      {!selected.movements.length && <p>Nenhum movimento registrado.</p>}
      {selected.movements.map(m => <div key={m.id} style={{ paddingBlock: 8, borderBottom: "1px solid #cbd5ce" }}>
        <strong>{labels[m.kind]} · {commissionMoney(m.cents)}</strong>
        <p>{m.created_at} · {m.reason} · Beneficiario {m.beneficiary_id} · Autor {m.actor_id}</p>
        <small>ID {m.id}{m.reverses_id ? ` · Compensa ${m.reverses_id}` : ""}</small>
      </div>)}
      <h3>Historico imutavel</h3>
      {selected.history.map(h => <details key={h.revision} style={{ paddingBlock: 8 }}>
        <summary>Revisao {h.revision} · {String(h.command.op)} · {h.created_at}</summary>
        <p>Autor {h.actor_id} · {String(h.command.reason)}</p>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(h.command, null, 2)}</pre>
      </details>)}
    </>}
  </section>;
}

function TermsEditor({ ledger, sales, disabled, onSave, onClose }: {
  ledger: SaleCommission | null; sales: OwnSale[]; disabled: boolean;
  onSave: (c: CommissionCommand) => void; onClose: () => void;
}) {
  const [parts, setParts] = useState([{ cents: "", due_date: "", key: "first" }]);
  const [error, setError] = useState("");
  const [agreements, setAgreements] = useState<Agreement[]>([]);
  const [agreementError, setAgreementError] = useState("");
  const [saleId, setSaleId] = useState(ledger?.sale_id || "");
  const [agreementId, setAgreementId] = useState(ledger?.partnership_id || "");
  useEffect(() => {
    let active = true;
    void Promise.resolve(supabase.rpc("crm_partnership_list")).then(({ data, error }) => {
      if (!active) return;
      if (error || !Array.isArray(data)) { setAgreementError("Acordos indisponiveis; novos planos com parceiros bloqueados."); return; }
      setAgreements(data.filter(a => a.status === "active" && a.conditions?.partner_percentage !== null &&
        a.conditions?.partner_percentage !== undefined && typeof a.id === "string" && Number.isSafeInteger(a.version))
        .map(a => ({ id: a.id, version: a.version, property_id: String(a.property_id), percentage: String(a.conditions.partner_percentage) })));
    }).catch(() => { if (active) setAgreementError("Acordos indisponiveis; novos planos com parceiros bloqueados."); });
    return () => { active = false; };
  }, []);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError("");
    const f = new FormData(e.currentTarget);
    try {
      const sale = sales.find(s => s.id === (ledger?.sale_id || f.get("sale")));
      if (!sale) throw new Error("Venda propria indisponivel. Atualize a sessao.");
      const agreement = agreements.find(a => a.id === agreementId && a.property_id === sale.property_id);
      if ((agreementId || ledger?.partnership_id) && !agreement) throw new Error("Acordo ativo e revisado indisponivel para esta venda.");
      const total = commissionCents(String(f.get("total")));
      const installments = parts.map(p => ({ cents: commissionCents(p.cents), due_date: p.due_date }));
      if (installments.reduce((s, p) => s + BigInt(p.cents), BigInt(0)) !== BigInt(total)) throw new Error("Parcelas devem somar o total exato.");
      onSave({ op: ledger ? "revise" : "create", ...(ledger ? { id: ledger.id, expected_revision: ledger.revision } : { sale_id: sale.id }),
        sale_revision: sale.revision, currency: "BRL", total_cents: total, installments, reason: String(f.get("reason")),
        ...(agreement ? { partnership_id: agreement.id, partnership_version: agreement.version } : {}) });
    } catch (e) { setError(e instanceof Error ? e.message : "Revise os valores."); }
  }
  return <form onSubmit={submit}>
    <fieldset disabled={disabled} style={{ border: 0, padding: 0, minWidth: 0 }}>
      <legend>{ledger ? "Revisar previsao" : "Nova previsao"}</legend>
      {error && <p role="alert">{error}</p>}
      {agreementError && <p role="status">{agreementError}</p>}
      <div style={grid}>
        {!ledger && <label>Venda<select name="sale" required style={input} value={saleId} onChange={e => { setSaleId(e.target.value); setAgreementId(""); }}><option value="">Selecionar</option>{sales.map(s => <option key={s.id} value={s.id}>#{s.id} · revisao {s.revision}</option>)}</select></label>}
        <label>Acordo aprovado<select value={agreementId} style={input} onChange={e => setAgreementId(e.target.value)}>
          {!ledger?.partnership_id && <option value="">Somente direito proprio</option>}
          {agreements.filter(a => a.property_id === sales.find(s => s.id === saleId)?.property_id && (!ledger?.partnership_id || a.id === ledger.partnership_id))
            .map(a => <option key={a.id} value={a.id}>{a.id} · v{a.version} · parceiro {a.percentage}%</option>)}
        </select></label>
        <label>Total negociado (R$)<input name="total" required inputMode="decimal" style={input} /></label>
        <label>Motivo<input name="reason" required maxLength={500} style={input} /></label>
      </div>
      {parts.map((p, index) => <div key={p.key} style={{ ...grid, marginBlock: 12 }}>
        <label>Parcela {index + 1} (R$)<input required inputMode="decimal" style={input} value={p.cents}
          onChange={e => setParts(parts.map((x, j) => j === index ? { ...x, cents: e.target.value } : x))} /></label>
        <label>Vencimento<input required type="date" style={input} value={p.due_date}
          onChange={e => setParts(parts.map((x, j) => j === index ? { ...x, due_date: e.target.value } : x))} /></label>
        <button type="button" aria-label={`Remover parcela ${index + 1}`} title="Remover parcela" disabled={parts.length === 1}
          onClick={() => setParts(parts.filter((_, j) => j !== index))}><Trash2 size={16} /></button>
      </div>)}
      <Button secondary disabled={disabled || parts.length >= 60} onClick={() => setParts([...parts, { cents: "", due_date: "", key: crypto.randomUUID() }])}><Plus size={16} />Parcela</Button>
      <Button disabled={disabled} type="submit"><Save size={16} />Salvar previsao</Button>
      <Button secondary disabled={disabled} onClick={onClose}>Fechar</Button>
    </fieldset>
  </form>;
}

function MovementEditor({ ledger, controller, userId, disabled, onSave }: {
  ledger: SaleCommission; controller: boolean; userId: string; disabled: boolean; onSave: (c: CommissionCommand) => void;
}) {
  const [op, setOp] = useState("receipt");
  const [error, setError] = useState("");
  const partnerView = ledger.partner_id === userId;
  const originals = ledger.movements.filter(m => m.kind !== "reversal" && (controller || m.kind !== "payment") && (!partnerView || m.beneficiary_id === userId));
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError("");
    const f = new FormData(e.currentTarget);
    try {
      onSave({ op: op as CommissionCommand["op"], id: ledger.id, expected_revision: ledger.revision,
        sale_revision: ledger.sale_revision, reason: String(f.get("reason")),
        ...(["receipt", "payment", "reverse"].includes(op) ? { cents: commissionCents(String(f.get("amount"))) } : {}),
        ...(op === "reverse" ? { reverses_id: f.get("original") } : ["receipt", "payment"].includes(op)
          ? { installment_id: f.get("installment"), beneficiary_id: f.get("beneficiary") } : {}) });
    } catch (e) { setError(e instanceof Error ? e.message : "Valor invalido."); }
  }
  return <form onSubmit={submit}>
    <fieldset disabled={disabled} style={{ border: 0, padding: 0, minWidth: 0 }}>
      <legend>Registrar movimento</legend>
      {error && <p role="alert">{error}</p>}
      <div style={grid}>
        <label>Acao<select value={op} onChange={e => setOp(e.target.value)} style={input}>
          <option value="receipt">Recebimento manual</option>
          {controller && !partnerView && <option value="payment">Pagamento manual</option>}
          {controller && ledger.owner_id !== userId && ledger.status === "forecast" && <option value="approve">Aprovar</option>}
          <option value="reverse">Estornar</option>{!partnerView && <option value="cancel">Cancelar</option>}
        </select></label>
        {["receipt", "payment"].includes(op) && <label>Parcela<select name="installment" required style={input}>{ledger.installments.map(i => <option key={i.id} value={i.id}>{i.ordinal} · {commissionMoney(i.cents)}</option>)}</select></label>}
        {["receipt", "payment"].includes(op) && <label>Beneficiario<select name="beneficiary" required style={input}>
          {!partnerView && <option value={ledger.owner_id}>Dono da venda</option>}
          {ledger.partner_id && <option value={ledger.partner_id}>{partnerView ? "Voce" : "Contraparte do acordo"}</option>}
        </select></label>}
        {op === "reverse" && <label>Movimento original<select name="original" required style={input}><option value="">Selecionar</option>{originals.map(m => <option key={m.id} value={m.id}>{labels[m.kind]} · {commissionMoney(m.cents)} · {m.id}</option>)}</select></label>}
        {["receipt", "payment", "reverse"].includes(op) && <label>Valor (R$)<input name="amount" required inputMode="decimal" style={input} /></label>}
        <label>Motivo<input name="reason" required maxLength={500} style={input} /></label>
      </div>
      <Button disabled={disabled} type="submit"><Save size={16} />Confirmar registro manual</Button>
    </fieldset>
  </form>;
}
