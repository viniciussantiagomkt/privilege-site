import type { Contact } from "./model";
import { EMPTY_PORTFOLIO_FILTERS, type PortfolioFilters } from "./operations";
import { validateInterest } from "./quick-service";
import { slugToCategoryLabel } from "../property-filters";

const categories: Record<string, string> = {
  apartamento: "apartamentos", casa: "casas", condominio: "condominios", terreno: "terrenos",
};

export function propertyMatchClients(rows: Contact[], userId: string) {
  if (!userId) return [];
  return rows.filter(c => c.broker_id === userId && ["cliente", "ambos"].includes(c.contact_type) && c.interest_profile && Object.keys(c.interest_profile).length > 0);
}

export function propertyMatchFilters(rows: Contact[], userId: string, clientId: number): PortfolioFilters {
  const client = propertyMatchClients(rows, userId).find(c => c.id === clientId);
  if (!client) throw Error("Cliente com perfil indisponível na carteira própria carregada.");
  // Validation reuses exact integer cents; budget strings pass through unchanged.
  const profile = validateInterest(client.interest_profile);
  const category = categories[profile.property_type || ""];
  const filters = {
    ...EMPTY_PORTFOLIO_FILTERS,
    city: profile.city?.trim() || "",
    category: category ? slugToCategoryLabel(category) : "",
    minPrice: profile.budget_min || "",
    maxPrice: profile.budget_max || "",
    bedrooms: profile.bedrooms ? String(profile.bedrooms) : "",
  };
  if (![filters.city, filters.category, filters.minPrice, filters.maxPrice, filters.bedrooms].some(Boolean))
    throw Error("O perfil não contém critérios compatíveis com estes filtros.");
  return filters;
}
