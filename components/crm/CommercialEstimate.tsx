"use client";
import { useId, useState } from "react";
import { RotateCcw } from "lucide-react";
import { commissionEstimate, estimateMoney } from "@/lib/crm/commission-estimate";
import { Button } from "./UI";

export function CommercialEstimate({ proposalValue }: { proposalValue: number }) {
  const id = useId();
  const [price, setPrice] = useState(String(proposalValue));
  const [commission, setCommission] = useState("");
  const [partner, setPartner] = useState("");
  let result: ReturnType<typeof commissionEstimate> | undefined;
  let error = "";
  try { result = commissionEstimate(price, commission, partner); }
  catch (caught) { error = caught instanceof Error ? caught.message : "Revise os valores."; }
  const complete = !!price.trim() && !!commission.trim() && !!partner.trim();
  return <section aria-label="Estimativa comercial" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
    <p><strong>Estimativa não salva</strong></p>
    <p id={`${id}-notice`}>Simulação de valores brutos, não de recebimentos reais. Não representa pagamento, contrato de parceria, direito a comissão ou aprovação de crédito.</p>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: 12 }}>
      {[
        { key: "price", label: "Preço negociado (R$)", value: price, change: setPrice, max: undefined },
        { key: "commission", label: "Comissão (%)", value: commission, change: setCommission, max: "100" },
        { key: "partner", label: "Parceria (% da comissão)", value: partner, change: setPartner, max: "100" },
      ].map(field => <label key={field.key} htmlFor={`${id}-${field.key}`} style={{ display: "grid", gap: 6, minWidth: 0 }}>
        {field.label}
        <input id={`${id}-${field.key}`} type="number" inputMode="decimal" min="0" max={field.max} step="0.01" required
          value={field.value} onChange={e => field.change(e.target.value)}
          aria-describedby={`${id}-notice ${id}-status`} aria-invalid={complete && !result}
          style={{ width: "100%", minWidth: 0, boxSizing: "border-box" }} />
      </label>)}
    </div>
    <div id={`${id}-status`} role="status" aria-live="polite">
      {!complete ? <p>Preencha preço e os dois percentuais para calcular.</p> : !result ? <p>{error}</p> :
        <dl style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 8, marginBlock: 16 }}>
          <dt>Comissão total estimada</dt><dd style={{ margin: 0 }}>{estimateMoney(result.totalCents)}</dd>
          <dt>Parcela estimada da parceria</dt><dd style={{ margin: 0 }}>{estimateMoney(result.partnerCents)}</dd>
          <dt>Parcela própria estimada</dt><dd style={{ margin: 0 }}>{estimateMoney(result.ownCents)}</dd>
        </dl>}
    </div>
    <Button secondary onClick={() => { setPrice(String(proposalValue)); setCommission(""); setPartner(""); }}><RotateCcw size={16} aria-hidden="true" />Limpar estimativa</Button>
  </section>;
}
