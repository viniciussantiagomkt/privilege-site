import type { NextConfig } from "next";
import { createHash } from "node:crypto";
import { resolvePreviewMediaPolicy } from "./lib/preview-media-build.mjs";

if (process.env.VERCEL && process.env.VERCEL_GIT_COMMIT_REF === "codex/crm-operational-candidate-20261207") {
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "";
  const forbidden = /^(SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SECRET_KEY|LEAD_WEBHOOK_URL|LEAD_WEBHOOK_SECRET|CRON_SECRET|META_APP_SECRET|META_WEBHOOK_VERIFY_TOKEN|META_LEAD_BINDINGS_JSON|WHATSAPP_ACCESS_TOKEN|WHATSAPP_SENDERS_JSON|WHATSAPP_WORKER_BEARER|TURNSTILE_SECRET_KEY|CAMPAIGN_TURNSTILE_SECRET_KEY|GOOGLE_ADS_REFRESH_TOKEN|NEXT_PUBLIC_GTM_ID|NEXT_PUBLIC_GA_ID|NEXT_PUBLIC_GA4_ID|NEXT_PUBLIC_META_PIXEL_ID|NEXT_PUBLIC_CLARITY_ID)$/;
  const activeExternal = /^(META_LEAD_INGRESS_ENABLED|META_LEAD_EXTERNAL_APPROVED|META_LEAD_PREVIEW_APPROVED|WHATSAPP_OUTBOUND_ENABLED|WHATSAPP_DELIVERY_ENABLED|WHATSAPP_EXTERNAL_APPROVED|CAMPAIGN_LANDING_ENABLED|CAMPAIGN_LANDING_EXTERNAL_APPROVED|CAMPAIGN_LANDING_PREVIEW_APPROVED)$/;
  if (process.env.VERCEL_ENV !== "preview" || process.env.CRM_OPERATIONAL_SCOPE !== "operational-review-v2" ||
      process.env.CRM_OPERATIONAL_BACKEND_GATE !== "reviewed" ||
      process.env.NEXT_PUBLIC_SUPABASE_URL !== "https://sdpqphiooiuglywcmkxv.supabase.co" ||
      createHash("sha256").update(key).digest("hex") !== "1d6911a13f337d0eec833199e2ed4b45ad44f2262e0b9a1e5b25c7c33ae131d5" ||
      Object.entries(process.env).some(([name, value]) => (forbidden.test(name) && !!value) || (activeExternal.test(name) && value === "true"))) {
    throw new Error("Operational Preview requires reviewed backend gates, verified staging public credentials and disabled external integrations. No privileged credentials allowed.");
  }
}

// Fail before build-time data fetching if this review branch is accidentally deployed.
const reviewBranch =
  process.env.VERCEL_GIT_COMMIT_REF === "codex/crm-operational-priority-20261125" ||
  process.env.VERCEL_GIT_COMMIT_REF === "work/crm-broker-quick-service-20261104" ||
  process.env.VERCEL_GIT_COMMIT_REF?.startsWith("work/crm-campaign-") ||
  process.env.VERCEL_GIT_COMMIT_REF ===
    "work/crm-marketing-notifications-20261019" ||
  process.env.VERCEL_GIT_COMMIT_REF === "work/crm-staging-audit-20261008" ||
  process.env.VERCEL_GIT_COMMIT_REF?.startsWith(
    "work/crm-integration-security-",
  ) ||
  process.env.VERCEL_GIT_COMMIT_REF?.startsWith("codex/crm-integration-");
if (reviewBranch) {
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    "";
  if (
    process.env.VERCEL_ENV === "production" ||
    process.env.NEXT_PUBLIC_SUPABASE_URL !==
      "https://sdpqphiooiuglywcmkxv.supabase.co" ||
    createHash("sha256").update(key).digest("hex") !==
      "1d6911a13f337d0eec833199e2ed4b45ad44f2262e0b9a1e5b25c7c33ae131d5" ||
    process.env.SUPABASE_SERVICE_ROLE_KEY
  ) {
    throw new Error(
      "CRM review branch requires the verified staging environment and public staging key, without a service-role key.",
    );
  }
}

const nextConfig: NextConfig = {
  async headers() {
    const local = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
    const connect = /^http:\/\/127\.0\.0\.1:\d+$/.test(local) ? local : "https://sdpqphiooiuglywcmkxv.supabase.co";
    return [{ source: "/simulacao", headers: [
      { key: "Cache-Control", value: "private, no-store, max-age=0" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, nosnippet" },
      { key: "Content-Security-Policy", value: `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${connect}; img-src 'self' data:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'` },
    ] }];
  },
  env: {
    PRIVILEGE_CAMPAIGN_LANDING_ORIGIN: process.env.CAMPAIGN_LANDING_ORIGIN || "",
    PRIVILEGE_MEDIA_POLICY: resolvePreviewMediaPolicy({
      VERCEL_ENV: process.env.VERCEL_ENV,
      VERCEL_GIT_COMMIT_REF: process.env.VERCEL_GIT_COMMIT_REF,
    }),
  },
  images: {
    unoptimized: Boolean(reviewBranch),
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "**",
      },
    ],
  },
};

export default nextConfig;
