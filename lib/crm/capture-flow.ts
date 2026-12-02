import type { Contact, CrmProperty, WorkspaceData } from "./model";

export function canResumeCapture(property: CrmProperty, userId: string, operations: boolean) {
  return Boolean(userId && !property.deleted_at && property.workflow_status === "rascunho" &&
    (operations || property.owner_id === userId || property.broker_id === userId));
}

export function captureOwners(data: WorkspaceData, userId: string): Contact[] {
  return userId ? data.clients.filter(contact => contact.broker_id === userId &&
    ["proprietario", "ambos"].includes(contact.contact_type)) : [];
}

export function linkedCaptureOwners(propertyId: number, data: WorkspaceData, userId: string) {
  return captureOwners(data, userId).filter(contact => data.crm_contact_links.some(link =>
    link.property_id === propertyId && link.contact_id === contact.id && link.relation === "proprietario"));
}
