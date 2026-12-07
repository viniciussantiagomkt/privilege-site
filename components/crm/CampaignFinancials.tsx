"use client";
import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { decimalBRL, type CampaignFinancials as Report } from "@/lib/crm/campaign-financials";
import { useWorkspace } from "./Workspace";

export function CampaignFinancials() {
  const ctx = useWorkspace();
  return <FinancialSession key={`${ctx.userId}:${ctx.role}`} />;
}
function FinancialSession() {
  const ctx = useWorkspace();
  const [campaign, setCampaign] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current++; }, []);
  return <section className="crm-panel" aria-label="Financeiro por campanha">
    <h2>Investimento e conversao</h2>
    <form className="crm-toolbar" onSubmit={async event => {
      event.preventDefault(); const values = new FormData(event.currentTarget);
      const token = ++sequence.current; setReport(null); setError(""); setBusy(true);
      try {
        const { data, error } = await supabase.rpc("crm_campaign_financial_report", { p_campaign: Number(campaign), p_since: values.get("since"), p_until: values.get("until") });
        if (token !== sequence.current) return;
        if (error || !data) setError(error?.code === "42501" ? "Campanha fora do seu escopo." : "Relatorio indisponivel neste ambiente. Nenhum indicador foi estimado.");
        else setReport(data as Report);
      } catch {
        if (token === sequence.current) setError("Falha de conexao. Nenhum indicador foi estimado.");
      } finally { if (token === sequence.current) setBusy(false); }
    }}>
      <label>Campanha<select required value={campaign} disabled={busy || ctx.loading || !!ctx.errors.crm_campaigns} onChange={event => { sequence.current++; setReport(null); setCampaign(event.target.value); }}><option value="">Selecionar</option>{ctx.data.crm_campaigns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Leads recebidos de<input type="date" name="since" required disabled={busy} /></label>
      <label>Ate<input type="date" name="until" required disabled={busy} /></label>
      <button type="submit" className="crm-button" disabled={busy || !campaign || !ctx.userId}><RefreshCw size={16} /> Consultar</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {report && <>
      <p>Coorte de leads do periodo; vendas confirmadas e recebimentos registrados ate a consulta. Nao representa fluxo de caixa limitado ao periodo.</p>
      <dl className="crm-detail-grid">{[
        ["Leads", report.cohort_leads], ["Vendas confirmadas", report.confirmed_sales], ["Clientes adquiridos", report.acquired_clients],
        ["Investimento", decimalBRL(report.spend_micros, 6)], ["CPL", decimalBRL(report.cpl, 0)], ["CAC", decimalBRL(report.cac, 0)],
        ["Volume de imoveis vendidos", decimalBRL(report.sales_volume, 0)], ["Comissoes aprovadas", decimalBRL(report.approved_commissions_cents)],
        ["Recebimentos de comissao registrados", decimalBRL(report.net_recorded_receipts_cents)],
        ["ROAS de comissoes registradas", report.roas_recorded_commissions === null ? "Indisponivel" : `${report.roas_recorded_commissions}x`],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {!report.cost_complete && <p role="status">Custos sem cobertura comprovada em BRL. CPL, CAC e ROAS ficam indisponiveis.</p>}
      <p>{report.ambiguous_sales_excluded} vendas excluidas por origem ambigua; {report.unverified_sales_excluded} vinculos sem confirmacao ou contexto vigente; {report.sales_without_approved_commission} vendas sem comissao aprovada. Volume de imoveis nao e receita da imobiliaria; registros de recebimento nao comprovam conciliacao bancaria.</p>
    </>}
  </section>;
}
