"use client";
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { presentationSelection, presentationMaterials, PRESENTATION_PROPERTY_LIMIT } from "@/lib/crm/presentation-selection";
import { supabase } from "@/lib/supabase";
import {
  assetsForProperty,
  eligibleProperty,
  sharePath,
  type Share,
} from "@/lib/crm/marketing";
import { useWorkspace } from "./Workspace";
import { Modal, Button, Empty } from "./UI";
export function ShareComposer({
  ...props
}: {
  propertyId?: number;
  leadId?: number;
  onClose: () => void;
}) {
  const ctx = useWorkspace();
  return <ShareComposerDraft key={`${ctx.userId}:${ctx.role}`} {...props} />;
}
function ShareComposerDraft({
  propertyId,
  leadId,
  onClose,
}: {
  propertyId?: number;
  leadId?: number;
  onClose: () => void;
}) {
  const ctx = useWorkspace();
  const [selectedProperty, setProperty] = useState("");
  const [propertyIds, setPropertyIds] = useState<number[]>(propertyId ? [propertyId] : []);
  const [selectedAssets, setAssets] = useState<number[]>([]);
  const [created, setCreated] = useState<Share | null>(null);
  const unavailable = ctx.loading || ctx.refreshing || !ctx.userId || ["session", "properties", "marketing_assets", "asset_relations", "development_units", "leads", "clients"].some(table => !!ctx.errors[table]);
  const available = presentationMaterials(propertyIds.map(id => assetsForProperty(
    ctx.data.marketing_assets,
    ctx.data.asset_relations,
    ctx.data.development_units,
    id,
  )));
  const properties = ctx.data.properties.filter((p) => eligibleProperty(p, ctx.userId));
  let selectionError = "";
  try { presentationSelection(propertyIds, properties.map(p => p.id)); }
  catch (error) { selectionError = (error as Error).message; }
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [shareError, setShareError] = useState("");
  const url = created ? `${window.location.origin}${sharePath(created)}` : "";
  async function copy() {
    try {
      await navigator.clipboard.writeText(
        `${created?.message || ""}\n${url}`.trim(),
      );
      setCopied(true);
    } catch {
      setShareError(
        "Não foi possível copiar. Selecione o link abaixo e copie manualmente.",
      );
    }
  }
  async function confirmShare() {
    if (!created) return;
    setSending(true);
    const saved = await ctx.run(
      () =>
        supabase.rpc("crm_confirm_presentation_share", {
          target_share: created.id,
        }),
      "Compartilhamento registrado no atendimento.",
    );
    if (saved) setShareError("");
    setSending(false);
  }
  return (
    <Modal
      title={
        created ? "Sua apresentação está pronta" : "Compartilhar apresentação"
      }
      description="Um link com os imóveis selecionados e os materiais aprovados para seu cliente."
      onClose={onClose}
      wide
    >
      {created ? (
        <div className="crm-share-result">
          <p>
            O link foi gerado e registrado no CRM. Confirme o compartilhamento
            depois de enviá-lo ao cliente.
          </p>
          <label>
            Link da apresentação
            <input
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
            />
          </label>
          <div className="crm-detail-actions">
            <Button onClick={() => void copy()}>
              {copied ? "Copiado" : "Copiar mensagem e link"}
            </Button>
            <a
              className="crm-button secondary"
              target="_blank"
              rel="noreferrer"
              href={url}
            >
              Abrir apresentação
            </a>
            {created.channel === "whatsapp" && (
              <a
                className="crm-button"
                target="_blank"
                rel="noreferrer"
                href={`https://wa.me/?text=${encodeURIComponent((created.message || "") + "\n" + url)}`}
              >
                Abrir WhatsApp
              </a>
            )}
            {created.lead_id && (
              <Button
                secondary
                disabled={sending || ctx.busy}
                onClick={() => void confirmShare()}
              >
                Confirmar envio ao lead
              </Button>
            )}
          </div>
          {created.channel === "direct" && (
            <p>Copie a mensagem e cole na conversa do Instagram.</p>
          )}
          {shareError && <p role="alert">{shareError}</p>}
        </div>
      ) : (
        <form
          className="crm-form"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            if (unavailable || selectionError) return;
            await ctx.run(async () => {
              const validatedIds = presentationSelection(propertyIds, properties.filter(p => eligibleProperty(p, ctx.userId)).map(p => p.id));
              const days = Number(f.get("days"));
              const { data, error } = await supabase
                .from("marketing_shares")
                .insert({
                  property_ids: validatedIds,
                  asset_ids: selectedAssets.filter((id) =>
                    available.some((a) => a.id === id),
                  ),
                  lead_id: Number(f.get("lead")) || null,
                  client_id: Number(f.get("client")) || null,
                  title: String(f.get("title")).trim(),
                  message: String(f.get("message")).trim(),
                  channel: String(f.get("channel")),
                  expires_at: new Date(
                    Date.now() + days * 86400000,
                  ).toISOString(),
                })
                .select("*")
                .single();
              if (!error) setCreated(data);
              return { error };
            }, "Apresentação gerada.");
          }}
        >
          {unavailable && <p role="alert">Dados indisponíveis ou atualizando. Aguarde para compor a apresentação.</p>}
          <fieldset disabled={ctx.busy || unavailable}>
            <div className="crm-form-grid">
              <div>
                <label>
                Adicionar imóvel
                <select
                  value={selectedProperty}
                  onChange={(e) => {
                    setProperty(e.target.value);
                  }}
                >
                  <option value="">Selecione</option>
                  {properties.filter(p => !propertyIds.includes(p.id)).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.property_code} · {p.title}
                    </option>
                  ))}
                </select>
                </label>
                <Button secondary disabled={!properties.some(p => p.id === Number(selectedProperty)) || propertyIds.includes(Number(selectedProperty)) || propertyIds.length >= PRESENTATION_PROPERTY_LIMIT} onClick={() => {
                  setPropertyIds([...propertyIds, Number(selectedProperty)]);
                  setProperty("");
                }}><Plus size={16} />Adicionar imóvel</Button>
              </div>
              <div className="full">
                <h3>Imóveis selecionados ({propertyIds.length}/12)</h3>
                {propertyIds.map(id => <div key={id} className="crm-detail-actions">
                  <span>{properties.find(p => p.id === id)?.title || "Imóvel indisponível"}</span>
                  <Button secondary onClick={() => {
                    const remaining = propertyIds.filter(value => value !== id);
                    setPropertyIds(remaining);
                    const allowed = presentationMaterials(remaining.map(value => assetsForProperty(ctx.data.marketing_assets, ctx.data.asset_relations, ctx.data.development_units, value)));
                    setAssets(selectedAssets.filter(assetId => allowed.some(asset => asset.id === assetId)));
                  }}><X size={16} />Remover</Button>
                </div>)}
                {selectionError && <p role="status">{selectionError}</p>}
              </div>
              <label>
                Título
                <input
                  required
                  name="title"
                  minLength={2}
                  maxLength={160}
                  defaultValue={
                    ctx.data.properties.find((p) => p.id === propertyId)
                      ?.title || "Imóvel selecionado para você"
                  }
                />
              </label>
              <label>
                Lead
                <select name="lead" defaultValue={leadId || ""}>
                  <option value="">Sem vínculo</option>
                  {ctx.data.leads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Cliente
                <select name="client">
                  <option value="">Sem vínculo</option>
                  {ctx.data.clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Canal
                <select name="channel">
                  <option value="copy">Copiar link</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="direct">Instagram Direct</option>
                </select>
              </label>
              <label>
                Validade
                <select name="days" defaultValue="7">
                  {[1, 7, 15, 30, 90].map((n) => (
                    <option key={n} value={n}>
                      {n} dias
                    </option>
                  ))}
                </select>
              </label>
              <label className="full">
                Mensagem
                <textarea
                  name="message"
                  rows={3}
                  maxLength={2000}
                  defaultValue="Olá! Separei uma apresentação deste imóvel para você. No link estão as características e os materiais disponíveis. Qualquer dúvida, estou à disposição."
                />
              </label>
            </div>
            <h3>Materiais aprovados</h3>
            <p>
              As fotos e características dos imóveis já fazem parte da
              apresentação.
            </p>
            <div className="crm-material-selection">
              {available.map((a) => (
                <label key={a.id}>
                  <input
                    type="checkbox"
                    checked={selectedAssets.includes(a.id)}
                    onChange={(e) =>
                      setAssets(
                        e.target.checked
                          ? [...selectedAssets, a.id]
                          : selectedAssets.filter((id) => id !== a.id),
                      )
                    }
                  />
                  <span>
                    {a.title}
                    <small>{a.category}</small>
                  </span>
                </label>
              ))}
            </div>
            {!available.length && (
              <p>Nenhum material adicional aprovado para este imóvel.</p>
            )}
            {!properties.length && (
              <Empty
                title="Nenhum imóvel elegível"
                description="Habilite a apresentação de um imóvel do qual você seja proprietário ou responsável. Ele pode estar em rascunho, pendente ou oculto do site."
              />
            )}
            <div className="crm-form-actions">
              <Button secondary onClick={onClose}>
                Cancelar
              </Button>
              <Button type="submit" disabled={ctx.busy || unavailable || !!selectionError}>
                Gerar apresentação
              </Button>
            </div>
          </fieldset>
        </form>
      )}
    </Modal>
  );
}
