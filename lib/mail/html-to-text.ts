const HTML_ENTITY_VALUES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  bull: "•",
};

function decodeEntity(_match: string, entity: string): string {
  const lower = entity.toLowerCase();
  if (lower.startsWith("#x")) {
    const value = Number.parseInt(lower.slice(2), 16);
    return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : _match;
  }
  if (lower.startsWith("#")) {
    const value = Number.parseInt(lower.slice(1), 10);
    return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : _match;
  }
  return HTML_ENTITY_VALUES[lower] ?? _match;
}

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&([a-z][a-z0-9]+|#\d+|#x[\da-f]+);/gi, decodeEntity);
}

export function normalizeMailText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function htmlToText(html: string): string {
  const withNewlines = html
    .replace(/<\s*(br\s*\/?>|\/(?:p|div|li|tr))\s*>/gi, "\n")
    .replace(/<\s*(style|script)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<[^>]*>/g, "");
  return normalizeMailText(decodeHtmlEntities(withNewlines));
}
