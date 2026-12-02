export const PRESENTATION_PROPERTY_LIMIT = 12;

export function presentationSelection(ids: number[], eligibleIds: number[]) {
  const unique = [...new Set(ids)];
  if (!unique.length || unique.length > PRESENTATION_PROPERTY_LIMIT)
    throw new Error("Selecione de 1 a 12 imoveis.");
  const allowed = new Set(eligibleIds);
  if (unique.some(id => !Number.isSafeInteger(id) || id <= 0 || !allowed.has(id)))
    throw new Error("Revise a selecao: ha imovel indisponivel ou sem autorizacao.");
  return unique;
}

export function presentationMaterials<T extends { id: number }>(groups: T[][]): T[] {
  return [...new Map(groups.flat().map(asset => [asset.id, asset])).values()];
}
