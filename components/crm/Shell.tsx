"use client";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { Fragment, useState, type ReactNode } from "react";
import {
  LayoutDashboard,
  Building2,
  Users,
  CalendarDays,
  Handshake,
  BarChart3,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
  Search,
  Bell,
  LogOut,
  ExternalLink,
  RefreshCw,
  ChevronRight,
  Target,
  CheckCheck,
  Megaphone,
  Link2,
  Zap,
  Landmark,
  ClipboardList,
  Wallet,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { initials, matches, dateTime } from "@/lib/crm/model";
import { useWorkspace } from "./Workspace";
import { workDestination } from "@/lib/crm/broker-workspace";
import { Modal, Empty, Badge, Button } from "./UI";
export const NAV = [
  { href: "/admin/meu-trabalho", label: "Meu Trabalho", icon: CalendarDays },
  { href: "/admin", label: "Visão geral", icon: LayoutDashboard },
  { href: "/admin/leads", label: "Leads e pipeline", icon: Target },
  { href: "/admin/imoveis", label: "Imóveis", icon: Building2 },
  { href: "/admin/contatos", label: "Clientes e proprietários", icon: Users },
  { href: "/admin/agenda", label: "Agenda e tarefas", icon: CalendarDays },
  { href: "/admin/negocios", label: "Propostas e vendas", icon: Handshake },
  { href: "/admin/parcerias", label: "Parcerias autorizadas", icon: Users },
  { href: "/admin/fechamento", label: "Financiamento e documentos", icon: ClipboardList },
  { href: "/admin/comissoes", label: "Comissões e recebimentos", icon: Wallet },
  { href: "/admin/campanhas", label: "Campanhas e origem", icon: Megaphone },
  { href: "/admin/analytics", label: "Resultados do site", icon: BarChart3 },
  { href: "/admin/marketing", label: "Central de Marketing", icon: Megaphone },
  { href: "/admin/apresentacoes", label: "Apresentações", icon: Link2 },
  {
    href: "/admin/empreendimentos",
    label: "Construtoras e empreendimentos",
    icon: Landmark,
  },
  { href: "/admin/automacoes", label: "Automações", icon: Zap },
  { href: "/admin/equipe", label: "Equipe e desempenho", icon: BarChart3 },
];
const NAV_GROUPS = [
  { label: "Meu Trabalho", paths: ["/admin/meu-trabalho", "/admin/leads", "/admin/agenda"] },
  { label: "Carteira", paths: ["/admin/imoveis", "/admin/contatos", "/admin/negocios", "/admin/parcerias", "/admin/fechamento", "/admin/comissoes"] },
  { label: "Marketing", paths: ["/admin/marketing", "/admin/apresentacoes", "/admin/campanhas", "/admin/empreendimentos"] },
  { label: "Gestão", paths: ["/admin", "/admin/analytics", "/admin/automacoes", "/admin/equipe"] },
];
export function CrmShell({ children }: { children: ReactNode }) {
  const localDemo = process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_CRM_DEMO === "synthetic-loopback" && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL || "");
  const path = usePathname();
  const ctx = useWorkspace();
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [notifications, setNotifications] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const active = NAV.find((n) => n.href === path) || NAV[0];
  const me = ctx.data.brokers.find((b) => b.id === ctx.userId);
  const unreadCount = ctx.unreadCount;
  const results = ctx.query
    ? [
        ...ctx.data.leads
          .filter((l) => matches(ctx.query, l.name, l.phone, l.email))
          .slice(0, 4)
          .map((l) => ({
            id: `lead${l.id}`,
            name: l.name,
            type: "Lead",
            href: `/admin/leads?lead=${l.id}`,
          })),
        ...ctx.data.properties
          .filter((p) =>
            matches(ctx.query, p.title, p.property_code, p.location),
          )
          .slice(0, 4)
          .map((p) => ({
            id: `p${p.id}`,
            name: p.title,
            type: p.property_code,
            href: workDestination("property", p.id),
          })),
        ...ctx.data.clients
          .filter((c) => matches(ctx.query, c.name, c.phone))
          .slice(0, 3)
          .map((c) => ({
            id: `c${c.id}`,
            name: c.name,
            type: "Contato",
            href: workDestination("contact", c.id),
          })),
      ]
    : [];
  return (
    <div className={`crm-app ${collapsed ? "crm-collapsed" : ""} ${path === "/admin/meu-trabalho" ? "crm-my-work-route" : ""}`}>
      <button
        aria-label="Fechar menu"
        hidden={!mobile}
        className="crm-sidebar-overlay"
        onClick={() => setMobile(false)}
      />
      <aside className={`crm-sidebar ${mobile ? "mobile-open" : ""}`}>
        <Link
          href="/admin"
          className="crm-brand"
          aria-label="Privilege - Visao geral"
          title="Privilege - Visao geral"
          onClick={() => setMobile(false)}
        >
          <Image
            src="/brand/symbol-blue.png"
            alt="Privilege"
            width={40}
            height={40}
          />
          <div>
            <strong>PRIVILEGE</strong>
            <span>WORKSPACE IMOBILIÁRIO</span>
          </div>
        </Link>
        <div className="crm-sidebar-caption">SEU ESPAÇO DE TRABALHO</div>
        <nav aria-label="Navegação CRM">
          {NAV_GROUPS.map(group => <Fragment key={group.label}>
          <p className="crm-nav-group">{group.label}</p>
          {group.paths.map(href => NAV.find(n => n.href === href)!).filter(n=>n.href!=="/admin/analytics"||ctx.operations).map((n) => (
            <Link
              key={n.href}
              href={n.href}
              title={n.label}
              aria-label={ctx.operations && n.href === "/admin/leads" ? "Leads e atribuição" : ctx.operations && n.href === "/admin/equipe" ? "Supervisão da equipe" : n.label}
              aria-current={n.href === path ? "page" : undefined}
              className={n.href === path ? "active" : ""}
              onClick={() => {
                setMobile(false);
                ctx.setQuery("");
              }}
            >
              <n.icon size={20} />
              <span>{ctx.operations && n.href === "/admin/leads" ? "Leads e atribuição" : ctx.operations && n.href === "/admin/equipe" ? "Supervisão da equipe" : n.label}</span>
              {n.href === path && <i />}
            </Link>
          ))}
          </Fragment>)}
        </nav>
        <div className="crm-sidebar-bottom">
          <div className="crm-sidebar-note">
            <span className="crm-live-dot" />
            <div>
              <strong>{localDemo ? "Demonstração local" : "Ambiente de homologação"}</strong>
              <p>{localDemo ? process.env.NEXT_PUBLIC_CRM_COMMERCE === "persistent-postgres" ? "PostgreSQL local · dados sintéticos" : "Dados sintéticos em memória" : "Dados do staging"}</p>
            </div>
          </div>
          <a href="/" target="_blank" rel="noreferrer" aria-label="Ver site público" title="Ver site público">
            <ExternalLink size={18} />
            <span>Ver site público</span>
          </a>
          <button onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? "Expandir menu" : "Recolher menu"} title={collapsed ? "Expandir menu" : "Recolher menu"}>
            {collapsed ? (
              <PanelLeftOpen size={18} />
            ) : (
              <PanelLeftClose size={18} />
            )}
            <span>{collapsed ? "Expandir menu" : "Recolher menu"}</span>
          </button>
          <button
            aria-label="Sair da conta"
            title="Sair da conta"
            onClick={() =>
              void ctx.run(() => supabase.auth.signOut(), "Sessão encerrada.")
            }
          >
            <LogOut size={18} />
            <span>Sair da conta</span>
          </button>
        </div>
      </aside>
      <div className="crm-workspace">
        <header className="crm-header">
          <button
            className="crm-icon-button crm-mobile-toggle"
            aria-label="Abrir navegação"
            onClick={() => setMobile(true)}
          >
            <Menu size={22} />
          </button>
          <div className="crm-breadcrumb">
            Workspace <ChevronRight size={14} />
            <strong>{active.label}</strong>
          </div>
          <div className="crm-search-wrap">
            <label className="crm-global-search">
              <Search size={18} />
              <input
                aria-label={path === "/admin/meu-trabalho" ? "Buscar nos registros desta aba" : "Buscar leads, imóveis e contatos"}
                aria-describedby={path === "/admin/meu-trabalho" ? "work-search-scope" : undefined}
                placeholder={path === "/admin/meu-trabalho" ? "Buscar nesta aba..." : "Buscar no workspace..."}
                value={ctx.query}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  ctx.setQuery(e.target.value);
                  setSearchOpen(true);
                }}
              />
              {ctx.query && (
                <button
                  aria-label="Limpar busca"
                  onClick={() => ctx.setQuery("")}
                >
                  <X size={14} />
                </button>
              )}
            </label>
            {searchOpen && ctx.query && path !== "/admin/meu-trabalho" && (
              <div className="crm-search-results">
                <div className="crm-panel-head">
                  <strong>Resultados</strong>
                  <button
                    className="crm-icon-button"
                    onClick={() => setSearchOpen(false)}
                    aria-label="Fechar resultados"
                  >
                    <X size={16} />
                  </button>
                </div>
                {results.length ? (
                  results.map((r) => (
                    <Link
                      key={r.id}
                      href={r.href}
                      onClick={() => setSearchOpen(false)}
                    >
                      <span>{r.name}</span>
                      <small>{r.type}</small>
                    </Link>
                  ))
                ) : (
                  <p>Nenhum resultado encontrado.</p>
                )}
              </div>
            )}
          </div>
          <div className="crm-header-actions">
            <button
              className="crm-icon-button"
              aria-label="Atualizar dados"
              disabled={ctx.refreshing}
              onClick={() => void ctx.reload()}
            >
              <RefreshCw
                size={18}
                className={ctx.refreshing ? "crm-spin" : ""}
              />
            </button>
            <button
              className="crm-icon-button crm-notification-button"
              aria-label={`Notificações: ${unreadCount ?? "indisponível"} não lidas`}
              onClick={() => setNotifications(true)}
            >
              <Bell size={20} />
              {unreadCount !== null && unreadCount > 0 && <i>{unreadCount}</i>}
            </button>
            <span className="crm-user-avatar">
              {initials(me?.name || ctx.email || "P")}
            </span>
            <div className="crm-user-info">
              <strong>
                {me?.name || ctx.email.split("@")[0] || "Sua conta"}
              </strong>
              <small>
                {ctx.role === "admin"
                  ? "Administrador"
                  : ctx.role === "manager"
                    ? "Gestor"
                    : "Corretor"}
              </small>
            </div>
          </div>
        </header>
        <main className="crm-main">
          {ctx.notice && (
            <div
              className={`crm-toast ${ctx.notice.error ? "error" : ""}`}
              role={ctx.notice.error ? "alert" : "status"}
              aria-live="polite"
            >
              <span>{ctx.notice.text}</span>
              <button
                aria-label="Fechar mensagem"
                onClick={() => ctx.setNotice(null)}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {ctx.errors.session && (
            <div role="alert" className="crm-alert">
              {ctx.errors.session}
            </div>
          )}
          <Fragment key={`${ctx.userId}:${ctx.role}`}>{children}</Fragment>
          <footer className="crm-footer">
            <span>
              Privilege Imóveis <b>•</b> Onde o privilégio tem endereço.
            </span>
            <span>
              {ctx.updatedAt
                ? `Atualizado às ${ctx.updatedAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
                : "Conectando ao workspace"}
              {ctx.realtimeStatus !== "SUBSCRIBED" &&
                " · Atualização periódica ativa"}
            </span>
          </footer>
        </main>
      </div>
      {notifications && (
        <Modal
          title="Sua central de notificações"
          description={`${unreadCount ?? "indisponível"} não lidas`}
          onClose={() => setNotifications(false)}
        >
          <p>
            Últimas 100 notificações. Atualização automática a cada 30 segundos
            e ao voltar à janela.
          </p>
          {ctx.errors.notifications && (
            <p role="alert">{ctx.errors.notifications}</p>
          )}
          {ctx.data.notifications.length ? (
            ctx.data.notifications.slice().map((n) => (
              <div key={n.id} className="crm-notification-row">
                <div>
                  <strong>{n.title}</strong>
                  <p>{n.description}</p>
                  <small>{dateTime(n.created_at)}</small>
                  {n.target_path &&
                    /^\/admin\/(imoveis\?imovel|marketing\?material|leads\?(lead|transferencia))=\d+$/.test(
                      n.target_path,
                    ) && <a href={n.target_path}>Abrir registro</a>}
                </div>
                {n.read ? (
                  <Badge tone="muted">Lida</Badge>
                ) : (
                  <Button
                    secondary
                    disabled={ctx.busy}
                    onClick={() =>
                      void ctx.run(() =>
                        supabase.rpc("crm_read_notification", {
                          target_notification: n.id,
                        }),
                      )
                    }
                  >
                    <CheckCheck size={16} />
                    Ler
                  </Button>
                )}
              </div>
            ))
          ) : (
            <Empty
              title={
                ctx.errors.notifications
                  ? "Consulta indisponível"
                  : "Tudo em dia"
              }
              description={
                ctx.errors.notifications
                  ? "Atualize para tentar carregar suas notificações novamente."
                  : "Suas notificações aparecerão aqui."
              }
            />
          )}
        </Modal>
      )}
    </div>
  );
}
