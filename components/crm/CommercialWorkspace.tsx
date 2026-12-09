"use client";
import { useState } from "react";
import { FileText, Handshake, Link2 } from "lucide-react";
import { Deals } from "./Deals";
import { ProposalWorkflow } from "./ProposalWorkflow";
import { CommercialChain } from "./CommercialChain";
import { useWorkspace } from "./Workspace";

export function CommercialWorkspace() {
  const ctx = useWorkspace();
  return <CommercialSession key={`${ctx.userId}:${ctx.role}`} />;
}
function CommercialSession() {
  const [view, setView] = useState<"proposals" | "sales" | "chain">("proposals");
  return <>
    <nav className="crm-tab-bar" aria-label="Visão comercial">
      <button aria-pressed={view === "proposals"} className={view === "proposals" ? "active" : ""} onClick={() => setView("proposals")}><FileText size={16} /> Propostas e negociações</button>
      <button aria-pressed={view === "sales"} className={view === "sales" ? "active" : ""} onClick={() => setView("sales")}><Handshake size={16} /> Vendas e fechamento</button>
      <button aria-pressed={view === "chain"} className={view === "chain" ? "active" : ""} onClick={() => setView("chain")}><Link2 size={16} /> Origem e conversão</button>
    </nav>
    {view === "sales" ? <Deals salesOnly /> : view === "chain" ? <CommercialChain /> : <section className="crm-commerce"><ProposalWorkflow /></section>}
  </>;
}
