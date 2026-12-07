export interface CampaignFinancials {
  campaign_id: number; scope: string; since: string; until: string; currency: "BRL";
  cohort_leads: number; confirmed_sales: number; acquired_clients: number; sales_volume: string;
  approved_commissions_cents: string; net_recorded_receipts_cents: string;
  ambiguous_sales_excluded: number; unverified_sales_excluded: number; sales_without_approved_commission: number;
  cost_complete: boolean; spend_micros: string | null; cpl: string | null; cac: string | null;
  roas_recorded_commissions: string | null; observed_at: string;
}
export function decimalBRL(value: string | null, units = 2): string {
  if (value === null) return "Indisponivel";
  if (!/^\d+(\.\d+)?$/.test(value) || !Number.isInteger(units) || units < 0 || units > 6) throw Error("Valor monetario invalido");
  const [whole, fractional = ""] = value.split(".");
  const digits = BigInt(whole);
  const ten = BigInt(10), hundred = BigInt(100), zero = BigInt(0), one = BigInt(1), two = BigInt(2);
  const cents = units === 0 ? digits * hundred + BigInt(fractional.padEnd(3, "0").slice(0, 2)) + (Number(fractional[2] || 0) >= 5 ? one : zero)
    : units <= 2 ? digits * ten ** BigInt(2 - units) : (digits + ten ** BigInt(units - 2) / two) / ten ** BigInt(units - 2);
  const integer = cents / hundred;
  const fraction = (cents % hundred).toString().padStart(2, "0");
  return `R$ ${integer.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${fraction}`;
}
