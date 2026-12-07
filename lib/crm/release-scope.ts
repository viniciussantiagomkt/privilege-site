const branch = "codex/crm-operational-priority-20261125";
const allowed = new Set(["/admin", "/admin/meu-trabalho", "/admin/contatos", "/admin/agenda", "/admin/imoveis", "/admin/leads", "/admin/negocios"]);

// Route restriction is additional to authentication/RLS, never a substitute for them.
export function operationalRouteBlocked(path: string, env: { VERCEL_ENV?: string; VERCEL_GIT_COMMIT_REF?: string; CRM_OPERATIONAL_SCOPE?: string }) {
  if (env.VERCEL_GIT_COMMIT_REF === "codex/crm-operational-candidate-20261207") {
    const normalized = path.length > 1 ? path.replace(/\/+$/, "") : path;
    const routes = new Set([...allowed, "/admin/parcerias", "/admin/fechamento", "/admin/comissoes", "/admin/campanhas", "/admin/automacoes", "/admin/apresentacoes", "/admin/marketing", "/admin/equipe", "/admin/empreendimentos"]);
    if (/^\/(api|apresentacao|apresentacoes)(\/|$)/.test(normalized)) return true;
    if (normalized === "/admin" || normalized.startsWith("/admin/"))
      return env.VERCEL_ENV !== "preview" || env.CRM_OPERATIONAL_SCOPE !== "operational-review-v2" || !routes.has(normalized);
    return false;
  }
  if (env.VERCEL_GIT_COMMIT_REF !== branch) return false;
  const normalized = path.length > 1 ? path.replace(/\/+$/, "") : path;
  if (normalized.startsWith("/api/") || normalized === "/api" || /^\/apresentac(?:ao|oes)(?:\/|$)/.test(normalized)) return true;
  if (normalized === "/admin" || normalized.startsWith("/admin/"))
    return env.VERCEL_ENV !== "preview" || env.CRM_OPERATIONAL_SCOPE !== "daily-operations" || !allowed.has(normalized);
  return false;
}
