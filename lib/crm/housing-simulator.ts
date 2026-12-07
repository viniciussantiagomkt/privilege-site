import type { SupabaseClient } from "@supabase/supabase-js";
import { estimateUnits } from "./commission-estimate";

/** v1: BRL integer cents; monthly interest rounded half-up; final residual settled.
 * No indexation, insurance, fees, CET, eligibility, or credit decision.
 * References (consulted 2026-12-07):
 * https://www3.bcb.gov.br/CALCIDADAO/publico/exibirMetodologiaFinanciamentoPrestacoesFixas.do?method=exibirMetodologiaFinanciamentoPrestacoesFixas
 * https://www.caixa.gov.br/Downloads/habitacao-documentos-gerais/passos_indexadores_amortizacao.pdf
 * Effective annual conversion is compound, NOT annual/12. Monthly fraction is
 * quantized to 12 decimal places for independent SQL/JS parity. SQL is authoritative.
 */
export const HOUSING_VERSION = "housing-v1";
export const HOUSING_NOTICE = "Estimativa interna, nao e CET, recomendacao financeira ou aprovacao de credito. Exclui seguros, tarifas, tributos e indexadores. FGTS e subsidio informados, sem verificacao de elegibilidade.";
export interface HousingInput {
  property_value: string; family_income: string; downpayment: string; fgts: string;
  subsidy: string | null; rate: string; rate_period: "monthly" | "annual_effective";
  months: number; system: "SAC" | "PRICE";
}
export interface HousingInstallment { month: number; payment: number; interest: number; amortization: number; balance: number }
export interface HousingResult {
  version: string; notice: string; principal: number; monthly_rate: string;
  total_interest: number; total_paid: number; commitment_percent: number;
  schedule: HousingInstallment[];
}
const MAX_CENTS = 1_000_000_000_000;
function integerPower(base: bigint, exponent: number) {
  let result = BigInt(1);
  while (exponent > 0) {
    if (exponent % 2) result *= base;
    exponent = Math.floor(exponent / 2);
    if (exponent) base *= base;
  }
  return result;
}
export function housingCalculate(input: HousingInput): HousingResult {
  if (!input || input.subsidy === null) throw Error("Subsidio desconhecido: informe uma estimativa explicita, inclusive zero.");
  const amount = (s: string) => { if (typeof s !== "string") throw Error("Valor monetario invalido."); return estimateUnits(s, MAX_CENTS); };
  const value = amount(input.property_value), income = amount(input.family_income);
  const own = amount(input.downpayment) + amount(input.fgts) + amount(input.subsidy);
  if (value <= 0 || income <= 0 || own > value) throw Error("Valor, renda ou recursos proprios invalidos.");
  if (!Number.isInteger(input.months) || input.months < 1 || input.months > 600 || !["SAC", "PRICE"].includes(input.system)) throw Error("Prazo ou sistema invalido.");
  if (!["monthly", "annual_effective"].includes(input.rate_period)) throw Error("Periodo da taxa invalido.");
  const percent = estimateUnits(input.rate, input.rate_period === "monthly" ? 500 : 10000) / 100;
  const raw = input.rate_period === "monthly" ? percent / 100 : Math.expm1(Math.log1p(percent / 100) / 12);
  const units = Math.round(raw * 1e12), rate = units / 1e12;
  const principal = value - own, n = input.months;
  // Exact rational annuity after rate quantization, including half-cent PMTs.
  const denominator = BigInt(1_000_000_000_000);
  let fixed = 0;
  if (units > 0) {
    const growth = integerPower(denominator + BigInt(units), n);
    const divisor = denominator * (growth - integerPower(denominator, n));
    const numerator = BigInt(principal) * BigInt(units) * growth;
    fixed = Number((numerator * BigInt(2) + divisor) / (divisor * BigInt(2)));
  }
  let balance = principal, totalInterest = 0;
  const schedule: HousingInstallment[] = [];
  for (let month = 1; month <= n; month++) {
    // BigInt keeps half-cent boundaries exact even at the maximum principal.
    const interest = Number((BigInt(balance) * BigInt(units) + BigInt(500_000_000_000)) / BigInt(1_000_000_000_000));
    const cumulative = Number((BigInt(principal) * BigInt(month) + BigInt(Math.floor(n / 2))) / BigInt(n));
    const previous = Number((BigInt(principal) * BigInt(month - 1) + BigInt(Math.floor(n / 2))) / BigInt(n));
    const amortization = month === n ? balance : Math.min(balance, input.system === "SAC" || rate === 0 ? cumulative - previous : Math.max(0, fixed - interest));
    balance -= amortization; totalInterest += interest;
    schedule.push({ month, payment: amortization + interest, interest, amortization, balance });
  }
  return { version: HOUSING_VERSION, notice: HOUSING_NOTICE, principal, monthly_rate: rate.toFixed(12), total_interest: totalInterest,
    total_paid: principal + totalInterest, commitment_percent: Math.max(...schedule.map(s => s.payment)) / income * 100, schedule };
}

export interface HousingRecord { revision: number; created_at: string; property_id: number; input: HousingInput; result: HousingResult }
export interface HousingHistory { revision: number; history: HousingRecord[] }
type Client = Pick<SupabaseClient, "rpc">;
export async function housingRPC<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(name, args);
  if (error) throw Error(error.code === "PT409" ? "Conflito de revisao ou chave. Atualize o historico antes de reenviar." : `Simulador indisponivel: ${error.message}`);
  if (data === null) throw Error("Simulador indisponivel: resposta ausente.");
  return data as T;
}
export const housingRead = (client: Client, clientId: number, before: number | null = null) => housingRPC<HousingHistory>(client, "crm_housing_read", { p_client: clientId, p_before: before });
export const housingSave = (client: Client, clientId: number, propertyId: number, revision: number, input: HousingInput, request: string) =>
  housingRPC<HousingRecord>(client, "crm_housing_save", { p_client: clientId, p_property: propertyId, p_revision: revision, p_input: { ...input, assumptions: HOUSING_VERSION }, p_request: request });
export const housingShare = (client: Client, clientId: number, revision: number, optIn: boolean, hours: number) =>
  housingRPC<{ token: string; expires_at: string }>(client, "crm_housing_share", { p_client: clientId, p_revision: revision, p_opt_in: optIn, p_hours: hours });
export const housingRevoke = (client: Client, clientId: number, revision: number) =>
  housingRPC<boolean>(client, "crm_housing_revoke", { p_client: clientId, p_revision: revision });
export interface HousingPresentation { version: string; notice: string; principal: number; monthly_rate: string; months: number; system: string; first: number; last: number; total_paid: number }
export const housingPublicRead = (client: Client, token: string) => housingRPC<HousingPresentation>(client, "crm_housing_public", { p_token: token });
