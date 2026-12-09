"use client";

import Script from "next/script";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, CheckCircle2, LoaderCircle } from "lucide-react";

type Turnstile = {
  render: (container: HTMLElement, options: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
const provider = () => (window as Window & { turnstile?: Turnstile }).turnstile;
const utmFields = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

export default function CampaignCaptureForm({ token, siteKey, contextPrefix }: { token: string; siteKey: string; contextPrefix: string }) {
  const container = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const actionId = useRef("");
  const submitting = useRef(false);
  const [ready, setReady] = useState(false);
  const [proof, setProof] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  useEffect(() => {
    const turnstile = provider();
    if (!ready || !turnstile || !container.current) return;
    actionId.current ||= crypto.randomUUID();
    widget.current = turnstile.render(container.current, {
      sitekey: siteKey, action: "campaign_capture", cData: `${contextPrefix}_${actionId.current}`, theme: "light", size: "flexible",
      callback: (value: string) => { setProof(value); setError(""); },
      "expired-callback": () => setProof(""),
      "error-callback": () => { setProof(""); setError("Não foi possível verificar a segurança. Tente novamente."); },
    });
    return () => { if (widget.current !== null) turnstile.remove(widget.current); widget.current = null; };
  }, [ready, siteKey, contextPrefix]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !proof || !actionId.current) return;
    const form = new FormData(event.currentTarget);
    const attribution: Record<string, string> = {};
    try {
      const query = new URLSearchParams(window.location.search);
      for (const field of utmFields) {
        const values = query.getAll(field);
        if (values.length > 1 || values.some(v => v.length > 160 || /[\x00-\x1f\x7f]/.test(v))) throw Error();
        if (values[0]?.trim()) attribution[field] = values[0].trim();
      }
    } catch { setError("O endereço contém uma origem inválida. Abra o link original novamente."); return; }
    submitting.current = true; setStatus("sending"); setError("");
    try {
      const response = await fetch("/api/integrations/campaigns/capture", {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "omit", redirect: "error",
        referrerPolicy: "no-referrer", signal: AbortSignal.timeout(20000),
        body: JSON.stringify({ token, action_id: actionId.current, name: form.get("name"), phone: form.get("phone"),
          consent: form.get("consent") === "on", turnstile: proof, attribution }),
      });
      if (!response.ok) throw Error();
      setStatus("sent");
    } catch {
      setStatus("idle"); setError("Não foi possível confirmar o envio. Verifique seus dados e tente novamente.");
      if (widget.current !== null) provider()?.reset(widget.current);
      setProof("");
    } finally { submitting.current = false; }
  }

  if (status === "sent") return <section role="status" className="py-10 text-center">
    <CheckCircle2 aria-hidden="true" className="mx-auto mb-4 text-emerald-700" size={36} />
    <h2 className="text-2xl font-semibold">Recebemos seu interesse</h2>
    <p className="mt-3 text-gray-600">Nossa equipe entrará em contato pelo telefone informado.</p>
  </section>;

  return <form onSubmit={submit} className="space-y-5" aria-busy={status === "sending"}>
    <Script id="campaign-turnstile" src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
      strategy="afterInteractive" onReady={() => setReady(true)} onError={() => setError("Verificação indisponível. Tente novamente mais tarde.")} />
    <fieldset disabled={status === "sending"} className="space-y-5">
      <div><label htmlFor="capture-name" className="mb-2 block text-sm font-medium">Nome</label>
        <input id="capture-name" name="name" autoComplete="name" required minLength={2} maxLength={160}
          className="w-full rounded-md border border-gray-300 bg-white px-3 py-3 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100" /></div>
      <div><label htmlFor="capture-phone" className="mb-2 block text-sm font-medium">Telefone com DDD</label>
        <input id="capture-phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" required minLength={10} maxLength={64}
          placeholder="(83) 99999-0000" className="w-full rounded-md border border-gray-300 bg-white px-3 py-3 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100" /></div>
      <label className="flex items-start gap-3 text-sm leading-6 text-gray-700">
        <input type="checkbox" name="consent" required className="mt-1 h-4 w-4 shrink-0 accent-emerald-700" />
        <span>Autorizo a Privilege Imóveis a usar meu nome e telefone para entrar em contato sobre este interesse.</span>
      </label>
    </fieldset>
    <div ref={container} className="min-h-[70px] w-full" aria-label="Verificação de segurança" />
    <p role="alert" className="min-h-6 text-sm text-red-700">{error}</p>
    <button type="submit" disabled={!proof || status === "sending"} className="flex min-h-12 w-full items-center justify-center gap-3 rounded-md bg-emerald-800 px-5 py-3 font-semibold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-50">
      {status === "sending" ? <LoaderCircle size={18} className="animate-spin" aria-hidden="true" /> : <ArrowRight size={18} aria-hidden="true" />}
      {status === "sending" ? "Enviando..." : "Quero receber contato"}
    </button>
    <noscript>Ative o JavaScript para concluir a verificação de segurança e enviar seu interesse.</noscript>
  </form>;
}
