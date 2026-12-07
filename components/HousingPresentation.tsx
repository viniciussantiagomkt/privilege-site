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
  return <main className="mx-auto min-h-screen max-w-3xl space-y-6 px-6 py-10" aria-label="Estimativa habitacional compartilhada">
    <header className="space-y-2 border-b border-[#446E87]/30 pb-6"><p className="font-semibold text-[#1D4052]">Privilege Imoveis</p><h1 className="text-2xl font-semibold text-[#1D4052]">Estimativa habitacional</h1></header>
    {error && <p role="alert">{error}</p>}
    {!error && !result && <p role="status">Consultando apresentacao...</p>}
    {result && <>
      <p className="text-sm leading-6">{result.notice}</p>
      <dl className="grid gap-6 border-y border-[#446E87]/30 py-6 text-sm [&_dt]:mb-1 [&_dt]:text-[#446E87] [&_dd]:text-lg [&_dd]:font-semibold sm:grid-cols-2">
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
