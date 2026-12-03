// Assigned by next.config at build time, never selected by a NEXT_PUBLIC flag.
export const restrictedCrmPreview = process.env.PRIVILEGE_CRM_RELEASE_POLICY === "restricted";
export const businessTables = new Set(["proposals", "negotiations", "sales", "sale_confirmations"]);
export function previewTables<T extends string>(tables: T[], restricted = restrictedCrmPreview): T[] {
  return restricted ? tables.filter(t => !businessTables.has(t)) : tables;
}
