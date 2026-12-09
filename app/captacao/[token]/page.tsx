import type { Metadata } from "next";
import Image from "next/image";
import CampaignCaptureForm from "@/components/CampaignCaptureForm";
import { loadCampaignLanding } from "@/lib/server/campaign-landing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Atendimento imobiliário", robots: { index: false, follow: false }, referrer: "no-referrer",
};

export default async function CampaignLandingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const view = await loadCampaignLanding(token, process.env);
  return <main className="min-h-screen bg-white text-gray-900">
    <header className="border-b border-gray-200 px-5 py-5">
      <div className="mx-auto max-w-5xl"><Image src="/brand/logo-horizontal-blue.png" alt="Privilege Imóveis" width={210} height={64} className="h-12 w-auto max-w-full object-contain" /></div>
    </header>
    {view.status !== "ready" ? <section className="mx-auto max-w-xl px-5 py-16">
      <h1 className="text-2xl font-semibold">Atendimento indisponível</h1>
      <p className="mt-4 text-gray-600">Este link não está disponível. Solicite um novo link à nossa equipe.</p>
    </section> : <>
      <section className="relative isolate min-h-[200px] overflow-hidden bg-gray-900 px-5 py-10">
        <Image src="/hero/campina-grande-skyline.jpg" alt="Campina Grande" fill sizes="100vw" className="-z-20 object-cover" />
        <div className="absolute inset-0 -z-10 bg-black/45" />
        <div className="mx-auto max-w-5xl">
          <p className="mb-3 text-sm font-medium text-white">Privilege Imóveis</p>
          <h1 className="max-w-3xl break-words text-3xl font-semibold leading-tight" style={{ color: "white" }}>{view.metadata.title}</h1>
          <p className="mt-3 max-w-xl text-base text-white">Converse com nossa equipe sobre {view.metadata.subject === "property" ? "este imóvel" : view.metadata.subject === "development" ? "seu próximo empreendimento" : "o imóvel que você procura"}.</p>
        </div>
      </section>
      <section className="mx-auto max-w-xl px-5 py-9">
        <h2 className="mb-6 text-xl font-semibold">Tenho interesse</h2>
        <CampaignCaptureForm token={token} siteKey={view.siteKey} contextPrefix={view.contextPrefix} />
      </section>
    </>}
    <footer className="border-t border-gray-200 px-5 py-6 text-center text-xs text-gray-500">Privilege Imóveis</footer>
  </main>;
}
