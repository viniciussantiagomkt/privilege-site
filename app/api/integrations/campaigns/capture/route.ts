import { captureCampaignLanding } from "@/lib/server/campaign-landing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function POST(request: Request) { return captureCampaignLanding(request, process.env); }
