import type { NextConfig } from "next";
import { createHash } from "node:crypto";
import { resolvePreviewMediaPolicy } from "./lib/preview-media-build.mjs";

// Fail before build-time data fetching if this review branch is accidentally deployed.
const reviewBranch =
  process.env.VERCEL_GIT_COMMIT_REF === "codex/crm-preview-minimal-gate-20261126" ||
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
  env: {
    PRIVILEGE_CRM_RELEASE_POLICY: ["codex/crm-operational-priority-20261125", "codex/crm-preview-minimal-gate-20261126"].includes(process.env.VERCEL_GIT_COMMIT_REF || "") ? "restricted" : "standard",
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
