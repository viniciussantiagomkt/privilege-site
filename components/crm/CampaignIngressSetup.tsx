"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Copy, Link2, RefreshCw, Save, Trash2, X } from "lucide-react";
import type { Campaign } from "@/lib/crm/campaigns";
import { canConfigureIngress, createBrowserLandingBinding, ingressMode, landingOrigin, listLandingBindings, revokeLandingBinding, saveMetaIngress, type LandingBinding } from "@/lib/crm/campaign-ingress-setup";
import { supabase } from "@/lib/supabase";
import { useWorkspace } from "./Workspace";
import { Badge, Button } from "./UI";

/** Parent mounts within a campaign detail surface; never grants management access to another owner. */
export function CampaignIngressSetup({ campaign, landingOrigin: origin }: { campaign: Campaign; landingOrigin: string }) {
  const ctx = useWorkspace();
  if (ctx.loading || !canConfigureIngress(campaign, ctx.userId, ctx.role, ctx.operations)) return null;
  const key = [ctx.userId, ctx.role, campaign.id, campaign.status, campaign.objective, campaign.platform, campaign.entry_channel,
    campaign.scope, campaign.routing, campaign.destination_broker_id, campaign.property_id, campaign.development_id, origin].join(":");
  return <OwnerIngressEditor key={key} campaign={campaign} origin={origin} />;
}

function OwnerIngressEditor({ campaign, origin }: { campaign: Campaign; origin: string }) {
  const uid = useId();
  const mounted = useRef(false), lock = useRef(false), readVersion = useRef(0);
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<LandingBinding[] | null>(null);
  const [listError, setListError] = useState(""), [notice, setNotice] = useState("");
  const [recent, setRecent] = useState<{ bindingId: string; url: string } | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const refresh = useCallback(async () => {
    const version = ++readVersion.current;
    try {
      const result = await listLandingBindings((name, args) => supabase.rpc(name, args), campaign.id);
      if (mounted.current && version === readVersion.current) setRows(result);
    } catch { if (mounted.current && version === readVersion.current) { setRows(null); setListError("Não foi possível consultar os vínculos. Tente atualizar."); } }
    finally { if (mounted.current && version === readVersion.current) setLoading(false); }
  }, [campaign.id]);
  useEffect(() => {
    mounted.current = true;
    const kickoff = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => { mounted.current = false; clearTimeout(kickoff); clearInterval(timer); };
  }, [refresh]);
  function reload() { setLoading(true); setListError(""); setRows(null); return refresh(); }

  async function run(operation: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setNotice("");
    try { await operation(); }
    catch (error) { if (mounted.current) setNotice(error instanceof Error ? error.message : "Não foi possível concluir a operação."); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  let route = "", originValid = false;
  try { route = ingressMode(campaign) === "institutional_unassigned" ? "Recepção institucional, sem atribuição" : "Responsável configurado na campanha"; } catch { /* Invalid routing stays disabled. */ }
  try { landingOrigin(origin); originValid = true; } catch { /* Parent must supply the approved canonical origin. */ }
  const active = campaign.status === "active" && campaign.objective === "leads" && !!route;
  const meta = active && campaign.platform === "meta" && campaign.entry_channel === "native_form";
  const landing = active && campaign.entry_channel === "site";
  const date = (value: string) => new Date(value).toLocaleString("pt-BR");

  function saveMeta(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    void run(async () => {
      await saveMetaIngress((name, args) => supabase.rpc(name, args), campaign, { pageId: String(form.get("page_id") || "").trim(),
        formId: String(form.get("form_id") || "").trim(), followUp: form.get("follow_up") === "on", enabled: form.get("enabled") === "on" });
      if (mounted.current) setNotice("Gravação dos metadados Meta confirmada. Ativação externa permanece pendente.");
    });
  }
  function createLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    void run(async () => {
      const created = await createBrowserLandingBinding((name, args) => supabase.rpc(name, args), campaign,
        { origin, days: Number(form.get("days")), followUp: form.get("follow_up") === "on" });
      if (!mounted.current) return;
      setRecent(created); setNotice("Vínculo criado. Link disponível somente nesta sessão da tela.");
      await reload();
    });
  }
  function revoke(bindingId: string) {
    void run(async () => {
      await revokeLandingBinding((name, args) => supabase.rpc(name, args), bindingId);
      if (!mounted.current) return;
      setRecent(current => current?.bindingId === bindingId ? null : current); setConfirmation(null);
      setNotice("Vínculo revogado."); await reload();
    });
  }

  return <section aria-labelledby={`${uid}-heading`} style={{ minWidth: 0 }}>
    <h3 id={`${uid}-heading`}>Entrada de contatos</h3>
    <p>Ativação externa: pendente de aprovação.</p>
    <p>Destino: {route || "Revisão necessária"}.</p>
    {meta && <form onSubmit={saveMeta} className="crm-form" aria-label="Vínculo Meta">
      <fieldset disabled={busy}><legend>Metadados Meta</legend>
        <div className="crm-form-grid">
          <label htmlFor={`${uid}-page`}>ID da página<input id={`${uid}-page`} name="page_id" required inputMode="numeric" pattern="[0-9]{1,30}" maxLength={30} autoComplete="off" /></label>
          <label htmlFor={`${uid}-form`}>ID do formulário<input id={`${uid}-form`} name="form_id" required inputMode="numeric" pattern="[0-9]{1,30}" maxLength={30} autoComplete="off" /></label>
        </div>
        <label className="crm-service-check"><input type="checkbox" name="enabled" />Vínculo habilitado no CRM</label>
        <label className="crm-service-check"><input type="checkbox" name="follow_up" />Criar tarefa e notificação internas</label>
        <Button type="submit" disabled={busy}><Save size={16} aria-hidden="true" /> Salvar metadados</Button>
      </fieldset>
    </form>}
    {landing && <form onSubmit={createLink} className="crm-form" aria-label="Novo vínculo landing">
      <fieldset disabled={busy || !originValid}><legend>Novo link de captação</legend>
        <label htmlFor={`${uid}-days`}>Validade em dias<input id={`${uid}-days`} name="days" type="number" required min={1} max={90} step={1} defaultValue={30} /></label>
        <label className="crm-service-check"><input type="checkbox" name="follow_up" />Criar tarefa e notificação internas</label>
        <Button type="submit" disabled={busy || !originValid}><Link2 size={16} aria-hidden="true" /> Criar link</Button>
      </fieldset>
      {!originValid && <p role="alert">Origem da landing não configurada.</p>}
    </form>}
    {!meta && !landing && <p>Novos vínculos indisponíveis para o estado ou canal desta campanha.</p>}
    {recent && <div className="crm-form" style={{ marginTop: 16 }}>
      <label htmlFor={`${uid}-link`}>Link recém-criado<input id={`${uid}-link`} readOnly value={recent.url} onFocus={event => event.currentTarget.select()} /></label>
      <div className="crm-detail-actions">
        <Button secondary onClick={() => { void run(async () => { try { await navigator.clipboard.writeText(recent.url); if (mounted.current) setNotice("Link copiado."); } catch { throw Error("Não foi possível copiar o link. Selecione o endereço acima."); } }); }}><Copy size={16} aria-hidden="true" /> Copiar link</Button>
        <button type="button" title="Ocultar link desta tela" aria-label="Ocultar link desta tela" disabled={busy} onClick={() => setRecent(null)} className="crm-icon-button"><X size={17} /></button>
      </div>
    </div>}
    <div className="crm-detail-actions" style={{ marginTop: 20 }}><h4>Vínculos de landing</h4>
      <button type="button" className="crm-icon-button" title="Atualizar vínculos" aria-label="Atualizar vínculos" disabled={loading || busy} onClick={() => void reload()}><RefreshCw size={17} /></button>
    </div>
    {loading ? <p role="status">Consultando vínculos...</p> : listError ? <p role="alert">{listError}</p> : rows?.length === 0 ? <p>Nenhum vínculo de landing.</p> :
      <ul style={{ listStyle: "none", padding: 0 }}>{rows?.map(row => {
        const expired = Date.parse(row.expires_at) <= now, revoked = row.revoked_at !== null;
        return <li key={row.id} style={{ padding: "12px 0", borderBottom: "1px solid #d1d5db", overflowWrap: "anywhere" }}>
          <Badge tone={revoked || expired ? "muted" : "green"}>{revoked ? "Revogado" : expired ? "Expirado" : "Vigente no CRM"}</Badge>
          <p>Criado em {date(row.created_at)} · Validade: {date(row.expires_at)}</p>
          <p>{row.mode === "institutional_unassigned" ? "Recepção institucional" : "Responsável configurado"} · Tarefa interna: {row.follow_up ? "sim" : "não"}</p>
          {!revoked && <div className="crm-detail-actions">{confirmation === row.id ? <>
            <span>Revogar este vínculo?</span><Button disabled={busy} onClick={() => revoke(row.id)}><Trash2 size={16} aria-hidden="true" /> Confirmar revogação</Button>
            <button type="button" title="Cancelar revogação" aria-label="Cancelar revogação" className="crm-icon-button" disabled={busy} onClick={() => setConfirmation(null)}><X size={17} /></button>
          </> : <button type="button" title="Revogar vínculo" aria-label={`Revogar vínculo criado em ${date(row.created_at)}`} className="crm-icon-button" disabled={busy} onClick={() => setConfirmation(row.id)}><Trash2 size={17} /></button>}</div>}
        </li>;
      })}</ul>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
