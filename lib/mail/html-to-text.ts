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
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start++;
  while (end > start && !lines[end - 1].trim()) end--;
  return lines.slice(start, end).join("\n");
}

const BLOCK_TAGS = new Set(["address", "article", "blockquote", "dd", "div", "dl", "dt", "footer",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "p", "pre", "section", "table", "tr"]);
const HIDDEN_TAGS = new Set(["head", "style", "script", "title", "template"]);
const SPACE = /\s/;

function* tokenize(html: string) {
  const tagName = /<(\/?)([a-z][\w:-]*)/iy;
  let cursor = 0;
  let textStart = 0;
  while (cursor < html.length) {
    const start = html.indexOf("<", cursor);
    if (start < 0) break;
    cursor = start + 1;
    if (html[cursor] === "!") {
      const comment = html.startsWith("<!--", start);
      const terminator = comment ? "-->" : ">";
      const end = html.indexOf(terminator, start + (comment ? 4 : 2));
      if (end < 0 && !comment) break;
      if (textStart < start) yield { text: html.slice(textStart, start) };
      textStart = cursor = end < 0 ? html.length : end + terminator.length;
      continue;
    }

    tagName.lastIndex = start;
    const tag = tagName.exec(html);
    if (!tag) continue;
    const name = tag[2].toLowerCase();
    const closing = !!tag[1];
    cursor = tagName.lastIndex;
    const attributesStart = cursor;
    while (cursor < html.length && html[cursor] !== ">" && html[cursor] !== "<") {
      const character = html[cursor++];
      if (character === '"' || character === "'") {
        const end = html.indexOf(character, cursor);
        cursor = end < 0 ? html.length : end + 1;
      }
    }
    if (html[cursor] !== ">") continue;

    if (textStart < start) yield { text: html.slice(textStart, start) };
    cursor++;
    if (!closing && HIDDEN_TAGS.has(name)) {
      const endTag = new RegExp("</" + name + "\\s*>", "gi");
      endTag.lastIndex = cursor;
      cursor = endTag.exec(html) ? endTag.lastIndex : html.length;
    } else {
      yield { name, closing, attributes: html.slice(attributesStart, cursor - 1) };
    }
    textStart = cursor;
  }
  if (textStart < html.length) yield { text: html.slice(textStart) };
}

function attribute(attributes: string, name: string): string | undefined {
  const keyToken = /[^\s"'<>/=]+/y;
  const bareValue = /[^\s"'=<>]+/y;
  let cursor = 0;
  while (cursor < attributes.length) {
    keyToken.lastIndex = cursor;
    const key = keyToken.exec(attributes)?.[0];
    if (!key) {
      cursor++;
      continue;
    }
    cursor = keyToken.lastIndex;
    while (cursor < attributes.length && SPACE.test(attributes[cursor])) cursor++;
    let value = "";
    if (attributes[cursor] === "=") {
      cursor++;
      while (cursor < attributes.length && SPACE.test(attributes[cursor])) cursor++;
      const quote = attributes[cursor];
      if (quote === "'" || quote === '"') {
        const end = attributes.indexOf(quote, cursor + 1);
        if (end < 0) break;
        value = attributes.slice(cursor + 1, end);
        cursor = end + 1;
      } else {
        bareValue.lastIndex = cursor;
        value = bareValue.exec(attributes)?.[0] ?? "";
        cursor += value.length;
      }
    }
    if (key.toLowerCase() === name) return decodeHtmlEntities(value);
  }
}

function integerAttribute(attributes: string, name: string): number | undefined {
  const value = attribute(attributes, name)?.trim() ?? "";
  const number = Number(value);
  if (/^[+-]?\d+$/.test(value) && Number.isSafeInteger(number)) return number;
}

export function htmlToText(html: string, { stopAtQuotedHistory = false } = {}): string {
  const lines: string[] = [];
  const lists: { ordered: boolean; next: number; step: number }[] = [];
  let line = "";
  let space = false;
  let pre = false;
  let markerOnly = false;

  function endLine(force = false) {
    if (line || force) lines.push(!pre && line === "\u00a0" ? "" : line);
    line = "";
    space = false;
    markerOnly = false;
  }

  for (const token of tokenize(html)) {
    if (token.text !== undefined) {
      const decoded = decodeHtmlEntities(token.text.replace(/&nbsp;/gi, "&#160;"));
      if (pre) {
        line += decoded;
        continue;
      }
      for (const part of decoded.match(/[ \t\r\n\f]+|[^ \t\r\n\f]+/g) ?? []) {
        if (/^[ \t\r\n\f]/.test(part)) {
          space = !!line && !markerOnly;
        } else {
          if (space) line += " ";
          line += part;
          space = false;
          markerOnly = false;
        }
      }
      continue;
    }

    const { name, closing, attributes } = token;
    if (stopAtQuotedHistory && !closing && (
      name === "blockquote" || /^(?:divRplyFwdMsg|appendonsend)$/i.test(attribute(attributes, "id") ?? "") ||
      /(?:^|\s)gmail_(?:quote|attr)(?:\s|$)/.test(attribute(attributes, "class") ?? "")
    )) break;

    if (name === "br") {
      endLine(true);
    } else if (name === "ol" || name === "ul") {
      endLine();
      if (closing) {
        lists.pop();
      } else {
        lists.push({
          ordered: name === "ol",
          next: name === "ol" ? integerAttribute(attributes, "start") ?? 1 : 1,
          step: name === "ol" && attribute(attributes, "reversed") !== undefined ? -1 : 1,
        });
      }
    } else if (name === "li") {
      endLine();
      if (!closing) {
        const list = lists.at(-1);
        let marker = "-";
        if (list?.ordered) {
          const value = integerAttribute(attributes, "value") ?? list.next;
          marker = value + ".";
          list.next = value + list.step;
        }
        line = "  ".repeat(Math.max(0, lists.length - 1)) + marker + "\u00a0";
        markerOnly = true;
      }
    } else if (BLOCK_TAGS.has(name)) {
      if (!markerOnly || closing) endLine();
      if (name === "pre") pre = !closing;
    } else if ((name === "td" || name === "th") && closing) {
      space = !!line;
    }
  }
  endLine();
  return normalizeMailText(lines.join("\n").replaceAll("\u00a0", " "));
}

export function comparableMailText(text: string): string {
  return text
    .replace(/^[^\S\r\n]*(?:[-*•◦▪‣●○]|-?\d+[.)])(?=[^\S\r\n]|$)/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}
