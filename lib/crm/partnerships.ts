import { supabase } from "@/lib/supabase";

export type PartnershipAction = "invite" | "revise" | "approve" | "accept" | "review" | "revoke";
export interface PartnershipConditions {
  version: number;
  terms: string;
  reason: string;
  partner_percentage: number | null;
}
export interface Partnership {
  id: string;
  owner_id: string;
  partner_id: string;
  property_id: number;
  status: "pending" | "active" | "revoked";
  revision: number;
  version: number;
  conditions: PartnershipConditions;
}
export interface PartnershipOptions {
  brokers: { id: string; name: string }[];
  properties: { id: number; title: string }[];
}
export interface PartnershipHistory {
  versions: (PartnershipConditions & { author_id: string; created_at: string })[];
  events: { id: number; version: number; revision: number; actor_id: string; action: PartnershipAction; created_at: string }[];
}
export interface PartnershipSnapshot {
  title: string;
  location: string;
  type: string | null;
  price: string;
  characteristics: { bedrooms: number; bathrooms: number; garage: number; area: string | null };
}
export interface PartnershipReview extends PartnershipConditions { id: string; revision: number }

export async function partnershipRpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    if (["PGRST202", "42883", "42P01"].includes(error.code)) {
      throw new Error("Parcerias indisponiveis: estrutura de banco ainda nao instalada.");
    }
    throw new Error(error.message);
  }
  if (data === null) throw new Error("Resposta de parcerias indisponivel.");
  return data as T;
}

export function partnershipPercentage(value: string): string | null {
  if (!value.trim()) return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value) || Number(value) > 100) {
    throw new Error("Percentual deve estar entre 0 e 100, com ate duas casas decimais.");
  }
  return value;
}

export function changePartnership(args: {
  id: string; action: PartnershipAction; revision: number; requestId: string;
  propertyId?: number; partnerId?: string; terms?: string; percentage?: string | null; reason?: string;
}) {
  return partnershipRpc<Omit<Partnership, "conditions">>("crm_partnership_change", {
    p_id: args.id, p_action: args.action, p_expected_revision: args.revision, p_request_id: args.requestId,
    p_property_id: args.propertyId ?? null, p_partner_id: args.partnerId ?? null,
    p_terms: args.terms ?? null, p_percentage: args.percentage ?? null, p_reason: args.reason ?? null,
  });
}
