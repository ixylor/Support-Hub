export function ticketReference(number: number): string {
  return "IMD-" + number;
}

export function parseTicketNumber(value: string): number | null {
  const digits = /^(?:imd-?|#)?([1-9][0-9]{3,9})$/i.exec(value.trim())?.[1];
  if (!digits) return null;
  const number = Number(digits);
  return number >= 1001 && number <= 2_147_483_647 ? number : null;
}

export function ticketNumberPath(number: number): string {
  return "/t/" + ticketReference(number);
}
