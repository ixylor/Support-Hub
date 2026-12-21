export function ticketReference(id: string): string {
  return id.slice(0, 8).toUpperCase();
}
