import { normalizeMailText } from "./html-to-text";

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function trimEmailUrlPunctuation(value: string): string {
  let end = value.length;
  while (end > 0 && /[.,!?:]/.test(value[end - 1])) end--;
  let url = value.slice(0, end);
  if (url.endsWith(";") && !url.endsWith("&amp;")) url = url.slice(0, -1);
  let excessClosingParens = url.split(")").length - url.split("(").length;
  while (excessClosingParens > 0 && url.endsWith(")")) {
    url = url.slice(0, -1);
    excessClosingParens -= 1;
  }
  return url;
}

export function linkify(escaped: string): string {
  return escaped.replace(/\bhttps?:\/\/(?:(?!&(?:lt|gt|quot|#39);)[^\s])+/gi, (match) => {
    const url = trimEmailUrlPunctuation(match);
    if (!URL.canParse(url)) return match;
    return '<a href="' + url + '">' + url + "</a>" + match.slice(url.length);
  });
}

const TAB_SIZE = 4;
const LIST_ITEM = /^([ \t]*)(?:(\d+)[.)]|[-*•])([ \t])(.*)$/;

export function escapeEmailHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => entities[character]);
}

export function wrapEmailHtml(html: string): string {
  return '<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.5">' + html + "</div>";
}

export function expandEmailTabs(text: string, column = 0): string {
  let expanded = "";
  let start = 0;
  for (let tab = text.indexOf("\t"); tab !== -1; tab = text.indexOf("\t", start)) {
    const width = TAB_SIZE - (column + tab - start) % TAB_SIZE;
    expanded += text.slice(start, tab) + " ".repeat(width);
    start = tab + 1;
    column = 0;
  }
  return expanded + text.slice(start);
}

export function parseEmailListItem(line: string) {
  const item = LIST_ITEM.exec(line);
  if (!item) return null;
  const number = item[2] === undefined ? undefined : Number(item[2]);
  if (number !== undefined && (!Number.isSafeInteger(number) || number > 2147483647)) return null;
  return { indent: expandEmailTabs(item[1]).length, number, text: item[4] };
}

function formatLine(line: string): string {
  return line.replace(/ +|[^ ]+/g, (part, offset: number) => {
    if (!part.startsWith(" ")) return linkify(escapeEmailHtml(part));
    const keepAll = offset === 0 || offset + part.length === line.length;
    return "&nbsp;".repeat(keepAll ? part.length : part.length - 1) + (keepAll ? "" : " ");
  });
}

export function textToEmailHtml(text: string): string {
  const blocks: string[] = [];
  const lists: { tag: "ol" | "ul"; indent: number; next: number }[] = [];
  let prose: string[] = [];

  function flushProse() {
    if (!prose.length) return;
    blocks.push('<p style="margin:0">' + prose.join("<br>") + "</p>");
    prose = [];
  }

  function closeList() {
    const list = lists.pop()!;
    blocks.push("</li></" + list.tag + ">");
  }

  const body = normalizeMailText(text);
  for (const raw of body ? body.split("\n") : []) {
    const line = expandEmailTabs(raw);
    const item = parseEmailListItem(line);
    if (!item) {
      while (lists.length) closeList();
      if (line.trim()) {
        prose.push(formatLine(line));
      } else {
        flushProse();
        blocks.push('<p style="margin:0">' + (formatLine(line) || "&nbsp;") + "</p>");
      }
      continue;
    }

    flushProse();
    const { indent, number } = item;
    const tag = number === undefined ? "ul" : "ol";
    while (lists.length && lists.at(-1)!.indent > indent) closeList();
    if (lists.at(-1)?.indent === indent && lists.at(-1)?.tag !== tag) closeList();
    let list = lists.at(-1);
    if (list?.indent === indent) {
      blocks.push("</li>");
    } else {
      blocks.push("<" + tag + (number !== undefined && number !== 1 ? ' start="' + number + '"' : "") +
        ' style="margin-top:0;margin-bottom:0">');
      list = { tag, indent, next: number ?? 1 };
      lists.push(list);
    }
    const value = number !== undefined && number !== list.next ? ' value="' + number + '"' : "";
    blocks.push("<li" + value + ">" + formatLine(item.text));
    if (number !== undefined) list.next = number + 1;
  }
  while (lists.length) closeList();
  flushProse();
  return wrapEmailHtml(blocks.join(""));
}
