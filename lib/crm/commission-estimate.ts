import type { WorkspaceData } from "./model";

export function estimateMoney(cents: number) {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("Centavos inválidos.");
  const integer = BigInt(cents);
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" })
    .formatToParts(integer / BigInt(100))
    .map(part => part.type === "fraction" ? String(integer % BigInt(100)).padStart(2, "0") : part.value).join("");
}

// Decimal text avoids binary floating-point multiplication before rounding.
export function estimateUnits(value: string, maximum = Number.MAX_SAFE_INTEGER): number {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d{1,14}(?:\.\d{1,2})?$/.test(normalized)) throw new Error("Informe um valor positivo ou zero, com até duas casas decimais e sem separador de milhar.");
  const [whole, fraction = ""] = normalized.split(".");
  const units = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0"));
  if (units > BigInt(maximum)) throw new Error("Valor fora do intervalo permitido.");
  return Number(units);
}

export function commissionEstimate(price: string, commissionPercent: string, partnerPercent: string) {
  const priceCents = estimateUnits(price);
  const commissionBasisPoints = estimateUnits(commissionPercent, 10000);
  const partnerBasisPoints = estimateUnits(partnerPercent, 10000);
  const roundedShare = (cents: number, basisPoints: number) =>
    Number((BigInt(cents) * BigInt(basisPoints) + BigInt(5000)) / BigInt(10000));
  const totalCents = roundedShare(priceCents, commissionBasisPoints);
  const partnerCents = roundedShare(totalCents, partnerBasisPoints);
  return { priceCents, totalCents, partnerCents, ownCents: totalCents - partnerCents };
}

export function ownEstimateProposal(data: WorkspaceData, userId: string, id: number) {
  if (!userId) return undefined;
  const proposal = data.proposals.find(p => p.id === id && p.broker_id === userId &&
    data.clients.some(c => c.id === p.client_id && c.broker_id === userId) &&
    data.properties.some(p2 => p2.id === p.property_id));
  if (!proposal || proposal.value === null || !Number.isFinite(proposal.value)) return undefined;
  try { estimateUnits(String(proposal.value)); return proposal; } catch { return undefined; }
}
