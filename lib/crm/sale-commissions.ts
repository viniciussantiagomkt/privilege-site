export interface CommissionInstallment {
  id: string; ordinal: number; due_date: string; cents: string;
  shares: { beneficiary_id: string; cents: string }[];
}
export interface CommissionMovement {
  id: string; installment_id: string; kind: "receipt" | "payment" | "reversal";
  cents: string; reverses_id: string | null; actor_id: string; reason: string; created_at: string;
  beneficiary_id: string;
}
export interface CommissionHistory {
  revision: number; actor_id: string; command: Record<string, unknown>;
  snapshot: Record<string, unknown>; created_at: string;
}
export interface SaleCommission {
  id: string; sale_id: string; owner_id: string; beneficiary_id: string;
  currency: "BRL"; total_cents: string; base_cents: string;
  partner_id: string | null; partnership_id: string | null; partnership_version: number | null; partner_percentage: string | null;
  revision: number; sale_revision: number; plan: number;
  status: "forecast" | "approved" | "cancelled";
  installments: CommissionInstallment[]; movements: CommissionMovement[]; history: CommissionHistory[];
}
export type CommissionCommand = Record<string, unknown> & {
  op: "create" | "revise" | "approve" | "receipt" | "payment" | "reverse" | "cancel";
  reason: string;
};
interface RpcClient {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
}
export class CommissionRpcError extends Error {
  readonly rolledBack: boolean;
  constructor(message: string, readonly code?: string) {
    super(message);
    this.rolledBack = !!code && ["PT409", "42501", "22023", "22007", "22008", "22P02", "23503", "23514", "54000"].includes(code);
  }
}
const MAX = BigInt("99999999999999");
export function commissionCents(value: string): string {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(normalized)) throw new Error("Valor invalido: use ate duas casas decimais, sem milhar.");
  const [whole, fraction = ""] = normalized.split(".");
  const cents = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0"));
  if (cents <= BigInt(0) || cents > MAX) throw new Error("Valor fora do limite.");
  return String(cents);
}
export function commissionMoney(cents: string): string {
  if (!/^\d{1,14}$/.test(cents)) throw new Error("Centavos invalidos.");
  const v = BigInt(cents);
  return `R$ ${(v / BigInt(100)).toLocaleString("pt-BR")},${String(v % BigInt(100)).padStart(2, "0")}`;
}
export function commissionBalance(ledger: SaleCommission, installmentId?: string, beneficiaryId?: string) {
  let received = BigInt(0), paid = BigInt(0);
  for (const m of ledger.movements) {
    if (installmentId && m.installment_id !== installmentId) continue;
    if (beneficiaryId && m.beneficiary_id !== beneficiaryId) continue;
    const original = m.kind === "reversal" ? ledger.movements.find(x => x.id === m.reverses_id) : m;
    if (!original || original.kind === "reversal" || original.beneficiary_id !== m.beneficiary_id || original.installment_id !== m.installment_id) throw new Error("Historico financeiro incompleto.");
    const value = BigInt(m.cents) * (m.kind === "reversal" ? BigInt(-1) : BigInt(1));
    if (original.kind === "receipt") received += value;
    else paid += value;
  }
  if (received < BigInt(0) || paid < BigInt(0) || paid > received) throw new Error("Saldo inconsistente.");
  return { received: String(received), paid: String(paid), available: String(received - paid) };
}
export function commissionProgress(ledger: SaleCommission) {
  if (ledger.status !== "approved") return ledger.status;
  const b = commissionBalance(ledger);
  if (b.paid === ledger.total_cents) return "payment_recorded";
  if (b.received === ledger.total_cents) return "received";
  return "approved";
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Resposta financeira invalida.");
  return value as Record<string, unknown>;
}
function string(v: unknown): string {
  if (typeof v !== "string") throw new Error("Resposta financeira invalida.");
  return v;
}
function integer(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) throw new Error("Revisao invalida.");
  return v;
}
function cents(v: unknown): string {
  const s = string(v);
  if (!/^[1-9]\d{0,13}$/.test(s)) throw new Error("Centavos invalidos na resposta.");
  return s;
}
function shareCents(v: unknown): string {
  return v === "0" ? "0" : cents(v);
}
function array(v: unknown, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) throw new Error("Resposta financeira incompleta ou fora do limite.");
  return v;
}
export function parseCommission(value: unknown): SaleCommission {
  const v = object(value);
  if (v.currency !== "BRL" || !["forecast", "approved", "cancelled"].includes(string(v.status)) || v.owner_id !== v.beneficiary_id) {
    throw new Error("Contrato financeiro nao suportado.");
  }
  const ledger: SaleCommission = {
    id: string(v.id), sale_id: string(v.sale_id), owner_id: string(v.owner_id), beneficiary_id: string(v.beneficiary_id),
    currency: "BRL", total_cents: cents(v.total_cents), base_cents: cents(v.base_cents),
    partner_id: v.partner_id === null ? null : string(v.partner_id),
    partnership_id: v.partnership_id === null ? null : string(v.partnership_id),
    partnership_version: v.partnership_version === null ? null : integer(v.partnership_version),
    partner_percentage: v.partner_percentage === null ? null : string(v.partner_percentage),
    revision: integer(v.revision), sale_revision: integer(v.sale_revision), plan: integer(v.plan),
    status: v.status as SaleCommission["status"],
    installments: array(v.installments, 60).map(value => { const i = object(value); return {
      id: string(i.id), ordinal: integer(i.ordinal), due_date: string(i.due_date), cents: cents(i.cents),
      shares: array(i.shares, 2).map(value => { const s = object(value); return { beneficiary_id: string(s.beneficiary_id), cents: shareCents(s.cents) }; }),
    }; }),
    movements: array(v.movements, 1000).map(value => { const m = object(value);
      if (!["receipt", "payment", "reversal"].includes(string(m.kind))) throw new Error("Movimento invalido.");
      return { id: string(m.id), installment_id: string(m.installment_id), kind: m.kind as CommissionMovement["kind"],
        cents: cents(m.cents), reverses_id: m.reverses_id === null ? null : string(m.reverses_id),
        beneficiary_id: string(m.beneficiary_id),
        actor_id: string(m.actor_id), reason: string(m.reason), created_at: string(m.created_at) };
    }),
    history: array(v.history, 1000).map(value => { const h = object(value); return {
      revision: integer(h.revision), actor_id: string(h.actor_id), command: object(h.command),
      snapshot: object(h.snapshot), created_at: string(h.created_at),
    }; }),
  };
  if (ledger.installments.reduce((sum, i) => sum + BigInt(i.cents), BigInt(0)) !== BigInt(ledger.total_cents)) {
    throw new Error("Parcelas nao conciliadas.");
  }
  for (const i of ledger.installments) {
    if (i.shares.length !== (ledger.partner_id ? 2 : 1) || new Set(i.shares.map(s => s.beneficiary_id)).size !== i.shares.length ||
      i.shares.some(s => s.beneficiary_id !== ledger.owner_id && s.beneficiary_id !== ledger.partner_id) ||
      i.shares.reduce((sum, s) => sum + BigInt(s.cents), BigInt(0)) !== BigInt(i.cents)) throw new Error("Divisao financeira inconsistente.");
  }
  return ledger;
}
export async function readSaleCommissions(client: RpcClient, id: string | null = null, before: string | null = null) {
  const { data, error } = await client.rpc("crm_sale_commission_read", { p_id: id, p_before: before });
  if (error) throw new CommissionRpcError(error.message, error.code);
  const rows = array(data, 101).map(parseCommission);
  if (id && (rows.length !== 1 || rows[0].id !== id || rows[0].history.length !== rows[0].revision)) {
    throw new Error("Historico financeiro incompleto. Nenhuma acao foi habilitada.");
  }
  if (id) commissionBalance(rows[0]);
  return { rows: rows.slice(0, 100), hasMore: rows.length > 100 };
}
export async function writeSaleCommission(client: RpcClient, requestId: string, command: CommissionCommand) {
  const { data, error } = await client.rpc("crm_sale_commission_command", { p_request_id: requestId, p_command: command });
  if (error) throw new CommissionRpcError(error.message, error.code);
  const result = object(data);
  return { id: string(result.id), revision: integer(result.revision),
    movement_id: result.movement_id === null ? null : string(result.movement_id) };
}
