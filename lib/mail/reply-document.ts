import { escapeEmailHtml, expandEmailTabs, linkify, parseEmailListItem, wrapEmailHtml } from "./text-to-html";

export const MAX_REPLY_TEXT = 20_000;
export const MAX_REPLY_INDENT = 8;
const MAX_DEPTH = 24;
const MAX_NODES = 4_096;
const MAX_DOCUMENT_SIZE = 256 * 1024;

const markStyles = {
  bold: ["strong", "font-weight:bold"],
  italic: ["em", "font-style:italic"],
  underline: ["u", "text-decoration:underline"],
  strike: ["s", "text-decoration:line-through"],
} as const;

type Mark = { type: keyof typeof markStyles } | { type: "link"; attrs: { href: string } };
type Inline = { type: "text"; text: string; marks?: Mark[] } | { type: "hardBreak" };
type Paragraph = { type: "paragraph"; attrs?: { indent: number }; content?: Inline[] };
type ListItem = { type: "listItem"; content: [Paragraph, ...Block[]] };
type List = { type: "bulletList"; content: ListItem[] }
  | { type: "orderedList"; attrs?: { start: number }; content: ListItem[] };
type Block = Paragraph | { type: "blockquote"; content: Block[] } | List;
export type ReplyDocument = { type: "doc"; content: Block[] };

export function isReplyLink(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value)) return false;
  if (!/^(?:https?:\/\/[^/\\]|mailto:[^?])/i.test(value)) return false;
  return URL.canParse(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function only(value: Record<string, unknown>, ...keys: string[]) {
  return Object.keys(value).every((key) => keys.includes(key));
}

function int(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function validMark(value: unknown): value is Mark {
  if (!record(value)) return false;
  if (value.type === "link") {
    return only(value, "type", "attrs") && record(value.attrs) &&
      only(value.attrs, "href") && isReplyLink(value.attrs.href);
  }
  return typeof value.type === "string" && Object.hasOwn(markStyles, value.type) && only(value, "type");
}

const blockTypes = ["paragraph", "blockquote", "bulletList", "orderedList"];

export function validateReplyDocument(value: unknown, onTextLimit?: () => void): ReplyDocument | null {
  let nodes = 0;
  let textLength = 0;
  let attributesLength = 0;

  function visit(node: unknown, allowed: string[], depth: number): boolean {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH || !record(node) ||
      typeof node.type !== "string" || !allowed.includes(node.type)) return false;
    const content = node.content;
    function children(types: string[], empty = false) {
      if (!Array.isArray(content) || content.length > MAX_NODES || (!empty && content.length === 0)) return false;
      for (const child of content) if (!visit(child, types, depth + 1)) return false;
      return true;
    }

    switch (node.type) {
      case "text": {
        if (!only(node, "type", "text", "marks") || typeof node.text !== "string" || !node.text ||
          /[\r\u0000]/.test(node.text)) return false;
        if ((textLength += node.text.length) > MAX_REPLY_TEXT) {
          onTextLimit?.();
          return false;
        }
        if (!Object.hasOwn(node, "marks")) return true;
        const marks = node.marks;
        if (!Array.isArray(marks) || marks.length > 5 || !Array.from(marks).every(validMark) ||
          new Set(marks.map((mark) => mark.type)).size !== marks.length) return false;
        for (const mark of marks) {
          if (mark.type === "link") attributesLength += mark.attrs.href.length;
        }
        return attributesLength <= MAX_DOCUMENT_SIZE;
      }
      case "hardBreak":
        return only(node, "type");
      case "paragraph":
        return only(node, "type", "attrs", "content") &&
          (!Object.hasOwn(node, "attrs") || (record(node.attrs) && only(node.attrs, "indent") &&
            int(node.attrs.indent, 0, MAX_REPLY_INDENT))) &&
          (!Object.hasOwn(node, "content") || children(["text", "hardBreak"], true));
      case "orderedList":
        return only(node, "type", "attrs", "content") &&
          (!Object.hasOwn(node, "attrs") || (record(node.attrs) && only(node.attrs, "start") &&
            int(node.attrs.start, -2147483648, 2147483647))) && children(["listItem"]);
      case "bulletList":
        return only(node, "type", "content") && children(["listItem"]);
      case "listItem":
        return only(node, "type", "content") && children(blockTypes) &&
          (node.content as Block[])[0].type === "paragraph";
      default:
        return only(node, "type", "content") && children(blockTypes);
    }
  }

  if (!visit(value, ["doc"], 0) || new TextEncoder().encode(JSON.stringify(value)).length > MAX_DOCUMENT_SIZE) return null;
  return value as ReplyDocument;
}

function textParagraph(text: string): Paragraph {
  return {
    type: "paragraph",
    attrs: { indent: 0 },
    ...(text ? { content: [{ type: "text", text }] } : {}),
  };
}

type ParsedListItem = NonNullable<ReturnType<typeof parseEmailListItem>>;

function replyLists(items: ParsedListItem[]): List[] | null {
  const lists: List[] = [];
  const open: { indent: number; list: List }[] = [];

  for (const { indent, number, text } of items) {
    const type = number === undefined ? "bulletList" : "orderedList";
    while (open.length && open.at(-1)!.indent > indent) open.pop();
    const current = open.at(-1);
    if (current?.indent === indent && (
      current.list.type !== type ||
      (current.list.type === "orderedList" && number !== (current.list.attrs?.start ?? 1) + current.list.content.length)
    )) open.pop();

    let active = open.at(-1);
    if (active?.indent !== indent) {
      // Each nesting level adds a list and a list item, then the item holds a paragraph and text.
      if (open.length * 2 + 4 > MAX_DEPTH) return null;
      const list: List = number === undefined
        ? { type: "bulletList", content: [] }
        : { type: "orderedList", attrs: { start: number }, content: [] };
      if (active) active.list.content.at(-1)!.content.push(list);
      else lists.push(list);
      active = { indent, list };
      open.push(active);
    }
    active.list.content.push({ type: "listItem", content: [textParagraph(text)] });
  }
  return lists;
}

export function replyDocumentFromText(text: string): ReplyDocument {
  const normalized = text.replace(/\r\n?/g, "\n").replaceAll("\0", "").slice(0, MAX_REPLY_TEXT);
  const lines = normalized.split("\n");
  const document: ReplyDocument = { type: "doc", content: [] };
  let items: ParsedListItem[] = [];

  function flushList(end: number) {
    if (!items.length) return;
    document.content.push(...(replyLists(items) ?? lines.slice(end - items.length, end).map(textParagraph)));
    items = [];
  }

  for (const [index, line] of lines.entries()) {
    const item = parseEmailListItem(line);
    if (item) {
      items.push(item);
    } else {
      flushList(index);
      document.content.push(textParagraph(line));
    }
  }
  flushList(lines.length);
  if (validateReplyDocument(document) && replyDocumentToText(document).length <= MAX_REPLY_TEXT) return document;

  const paragraphs: ReplyDocument = { type: "doc", content: lines.map(textParagraph) };
  if (validateReplyDocument(paragraphs)) return paragraphs;
  // Keep line breaks in one text node when separate paragraphs exceed the node budget.
  return { type: "doc", content: [textParagraph(normalized)] };
}

export function replyDocumentToText(document: ReplyDocument): string {
  function blockText(block: Block, depth: number): string {
    switch (block.type) {
      case "paragraph":
        return block.content?.map((node) => node.type === "text" ? node.text : "\n").join("") ?? "";
      case "blockquote":
        return block.content.map((child) => blockText(child, depth)).join("\n");
      default:
        return block.content.map(({ content }, index) => {
          const marker = block.type === "orderedList" ? (block.attrs?.start ?? 1) + index + "." : "-";
          return "  ".repeat(depth) + marker + " " + content.map((child) => blockText(child, depth + 1)).join("\n");
        }).join("\n");
    }
  }
  return document.content.map((block) => blockText(block, 0)).join("\n");
}

export function replyDocumentHasText(document: ReplyDocument): boolean {
  function hasText(node: ReplyDocument | Block | ListItem | Inline): boolean {
    if (node.type === "text") return !!node.text.trim();
    return "content" in node && !!node.content?.some(hasText);
  }
  return hasText(document);
}

export function replyDocumentToHtml(document: ReplyDocument): string {
  function paragraphHtml(paragraph: Paragraph): string {
    let column = 0;
    const paragraphText = paragraph.content?.map((node) => node.type === "text" ? node.text : "\n").join("") ?? "";
    let offset = 0;
    const content = paragraph.content?.map((node) => {
      if (node.type === "hardBreak") {
        column = 0;
        offset++;
        return "<br>";
      }
      const hasLink = node.marks?.some((mark) => mark.type === "link");
      let html = node.text.split("\n").map((line, index, lines) => {
        const expanded = expandEmailTabs(line, column);
        column = index === lines.length - 1 ? column + expanded.length : 0;
        const formatted = expanded.replace(/ +|[^ ]+/g, (part, start: number) => {
          if (!part.startsWith(" ")) {
            const escaped = escapeEmailHtml(part);
            return hasLink ? escaped : linkify(escaped);
          }
          const before = start === 0 ? paragraphText[offset - 1] : expanded[start - 1];
          const after = start + part.length === expanded.length ? paragraphText[offset + line.length] : expanded[start + part.length];
          const preserveRun = !before || !after || /[\s]/.test(before) || /[\s]/.test(after);
          return "&nbsp;".repeat(part.length - (preserveRun ? 0 : 1)) + (preserveRun ? "" : " ");
        });
        offset += line.length + (index < lines.length - 1 ? 1 : 0);
        return formatted;
      }).join("<br>");
      for (const mark of node.marks ?? []) {
        if (mark.type === "link") {
          html = '<a href="' + escapeEmailHtml(mark.attrs.href) + '" style="text-decoration:underline">' + html + "</a>";
        } else {
          const [tag, style] = markStyles[mark.type];
          html = '<' + tag + ' style="' + style + '">' + html + '</' + tag + '>';
        }
      }
      return html;
    }).join("");
    const indent = paragraph.attrs?.indent ?? 0;
    return '<p style="margin:0' + (indent ? ";margin-left:" + indent * 24 + "px" : "") + '">' + (content || "&nbsp;") + "</p>";
  }

  function blockHtml(block: Block): string {
    if (block.type === "paragraph") return paragraphHtml(block);
    if (block.type === "blockquote") {
      // Outlook's full-body fallback treats blockquotes as prior correspondence.
      return '<div style="margin:0 0 0 12px;padding-left:12px;border-left:2px solid #999">' +
        block.content.map(blockHtml).join("") + "</div>";
    }
    const tag = block.type === "orderedList" ? "ol" : "ul";
    const start = block.type === "orderedList" && (block.attrs?.start ?? 1) !== 1 ? ' start="' + block.attrs!.start + '"' : "";
    return "<" + tag + start + ' style="margin-top:0;margin-bottom:0">' +
      block.content.map((item) => "<li>" + item.content.map(blockHtml).join("") + "</li>").join("") + "</" + tag + ">";
  }

  return wrapEmailHtml(document.content.map(blockHtml).join(""));
}
