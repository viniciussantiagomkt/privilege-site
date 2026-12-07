"use client";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { housingPublicRead, type HousingPresentation as Presentation } from "@/lib/crm/housing-simulator";
import { estimateMoney } from "@/lib/crm/commission-estimate";

export function HousingPresentation() {
  const [result, setResult] = useState<Presentation | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const token = window.location.hash.slice(1);
    if (!/^[a-f0-9]{64}$/.test(token)) {
      queueMicrotask(() => { if (active) setError("Apresentacao indisponivel."); });
    } else {
      housingPublicRead(supabase, token).then(value => { if (active) setResult(value); })
        .catch(() => { if (active) setError("Apresentacao indisponivel, expirada ou revogada."); });
    }
    return () => { active = false; };
  }, []);
  return <main className="mx-auto max-w-3xl p-6" aria-label="Estimativa habitacional compartilhada">
    <p>Privilege Imoveis</p><h1>Estimativa habitacional</h1>
    {error && <p role="alert">{error}</p>}
    {!error && !result && <p role="status">Consultando apresentacao...</p>}
    {result && <>
      <p>{result.notice}</p>
      <dl className="grid gap-4 sm:grid-cols-2">
        <div><dt>Sistema / prazo</dt><dd>{result.system} / {result.months} meses</dd></div>
        <div><dt>Valor financiado estimado</dt><dd>{estimateMoney(result.principal)}</dd></div>
        <div><dt>Taxa mensal equivalente informada</dt><dd>{(Number(result.monthly_rate) * 100).toFixed(8)}%</dd></div>
        <div><dt>Primeira parcela</dt><dd>{estimateMoney(result.first)}</dd></div>
        <div><dt>Ultima parcela</dt><dd>{estimateMoney(result.last)}</dd></div>
        <div><dt>Total estimado</dt><dd>{estimateMoney(result.total_paid)}</dd></div>
      </dl>
      <p>Valores sujeitos a analise e simulacao oficial da instituicao financeira. Nenhuma aprovacao foi concedida.</p>
      <p>Metodo {result.version}. Sem nome, renda, telefone ou documentos pessoais.</p>
    </>}
  </main>;
}
