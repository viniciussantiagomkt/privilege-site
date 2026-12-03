"use client";
import { useState } from "react";
import { FileText, Handshake } from "lucide-react";
import { Deals } from "./Deals";
import { ProposalWorkflow } from "./ProposalWorkflow";
import { useWorkspace } from "./Workspace";

export function CommercialWorkspace() {
  const ctx = useWorkspace();
  return <CommercialSession key={`${ctx.userId}:${ctx.role}`} />;
}
function CommercialSession() {
  const [sales, setSales] = useState(false);
  return <>
    <nav className="crm-tab-bar" aria-label="Visão comercial">
      <button aria-pressed={!sales} className={!sales ? "active" : ""} onClick={() => setSales(false)}><FileText size={16} /> Propostas e negociações</button>
      <button aria-pressed={sales} className={sales ? "active" : ""} onClick={() => setSales(true)}><Handshake size={16} /> Vendas e fechamento</button>
    </nav>
    {sales ? <Deals salesOnly /> : <section className="crm-commerce"><ProposalWorkflow /></section>}
  </>;
}
