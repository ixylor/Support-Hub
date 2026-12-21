export function formatTicketTime(value: Date, timeZone?: string, locale?: string) {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }).format(value);
}

export function formatTicketRelativeTime(value: Date, now: number, locale?: string) {
  const seconds = (value.getTime() - now) / 1000;
  const size = Math.abs(seconds);
  const unit = size < 60 ? "second" : size < 3600 ? "minute" : size < 86400 ? "hour" : "day";
  const denominator = { second: 1, minute: 60, hour: 3600, day: 86400 }[unit];
  const amount = size < 60 ? 0 : Math.trunc(seconds / denominator);
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" }).format(amount, unit);
}
