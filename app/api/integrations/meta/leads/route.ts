import { metaLeadIngress } from "@/lib/server/meta-lead-ingress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET(request: Request) { return metaLeadIngress(request, process.env); }
export function POST(request: Request) { return metaLeadIngress(request, process.env); }
