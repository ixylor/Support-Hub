import { MAX_REPLY_TEXT, replyDocumentToText, validateReplyDocument, type ReplyDocument } from "./reply-document";
import { trimEmailUrlPunctuation } from "./text-to-html";

type Paragraph = Extract<ReplyDocument["content"][number], { type: "paragraph" }>;
type Block = ReplyDocument["content"][number];
type ListItem = Extract<Block, { type: "bulletList" }>["content"][number];
type Inline = NonNullable<Paragraph["content"]>[number];
type TextNode = Extract<Inline, { type: "text" }>;

const tags = { bold: "b", italic: "i", underline: "u", strike: "s" } as const;
const escapeText = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const decodeText = (text: string) => text.replace(/&(?:amp|lt|gt);/g, (entity) => (
  entity === "&amp;" ? "&" : entity === "&lt;" ? "<" : ">"
));

function mapParagraphs(document: ReplyDocument, map: (paragraph: Paragraph) => Paragraph): ReplyDocument {
  function visit(block: Block): Block {
    switch (block.type) {
      case "paragraph": return map(block);
      case "blockquote": return { ...block, content: block.content.map(visit) };
      default: return {
        ...block,
        content: block.content.map((item): ListItem => {
          const [first, ...rest] = item.content;
          return { ...item, content: [map(first), ...rest.map(visit)] };
        }),
      };
    }
  }
  return { ...document, content: document.content.map(visit) };
}

export interface WritingBlock {
  number: number;
  text: string;
}

function paragraphTemplate(paragraph: Paragraph) {
  const parts: (string | { node: TextNode; text: string })[] = [];
  const original = paragraph.content ?? [];
  const lineBreaks: boolean[] = [];
  let link = 0;
  for (const node of original) {
    if (node.type === "hardBreak") {
      parts.push("<br/>");
      lineBreaks.push(true);
      continue;
    }
    for (let index = node.text.indexOf("\n"); index !== -1; index = node.text.indexOf("\n", index + 1)) {
      lineBreaks.push(false);
    }
    const names = (node.marks ?? []).map((mark) => mark.type === "link" ? `l${++link}` : tags[mark.type]);
    parts.push(...names.map((name) => `<${name}>`));
    parts.push({ node, text: node.text });
    parts.push(...names.reverse().map((name) => `</${name}>`));
  }
  const plainText = original.map((node) => node.type === "text" ? node.text : "\n").join("");
  const text = parts.map((part) => typeof part === "string" ? part : escapeText(part.text)).join("");
  return {
    parts, plainText, text, lineBreaks,
    canRetry: original.every((node) => node.type === "hardBreak" || !node.marks?.length),
  };
}

export function encodeWritingBlocks(document: ReplyDocument): WritingBlock[] {
  const blocks: WritingBlock[] = [];
  mapParagraphs(document, (paragraph) => {
    blocks.push({ number: blocks.length + 1, text: paragraphTemplate(paragraph).text });
    return paragraph;
  });
  return blocks;
}

const months = [
  "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?",
  "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre",
  "janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre",
  "Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember",
].join("|");
const digits = String.raw`[+\-−]?\p{Nd}+(?:[.,:/–-]\p{Nd}+)*(?:e[+\-−]?\p{Nd}+)?(?:[%‰])?`;
const currencies = String.raw`USD|EUR|GBP|INR|JPY|CAD|AUD|CHF|CNY|NZD|HKD|SGD|SEK|NOK|DKK|BRL|MXN|ZAR|AED|SAR|PLN|KRW|dollars?|euros?|pounds?|rupees?|yen|cents?`;
const numberWords = "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion";
const wordFact = new RegExp(`^(?:${months}|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|today|tomorrow|yesterday)$`, "iu");
const emailLocal = String.raw`[\p{L}\p{N}._%+!#$&*=/^{}|~'-]`;
const wordEnd = String.raw`(?![\p{L}\p{M}\p{N}_])`;
const numberWord = String.raw`(?:${numberWords})${wordEnd}`;
const currencyPrefix = String.raw`(?:\p{Sc}|(?<![\p{L}\p{M}\p{N}_])(?:${currencies}))`;
const currencySuffix = String.raw`(?:\p{Sc}|(?:${currencies})${wordEnd})`;
const meridiem = String.raw`[ap](?:m|\.m\.?)`;
const amountDigits = String.raw`(?:(?<!\p{Nd}[ \u00a0\u202f])[+\-−]?\p{Nd}{1,3}(?:[ \u00a0\u202f]\p{Nd}{3})+(?!\p{Nd})(?:[.,]\p{Nd}+)?|${digits})`;

// Start checks and DNS label limits keep failed address matches from rescanning long runs.
const factTokens = new RegExp([
  String.raw`(?<web>(?<![a-z0-9+.-])(?:[a-z][a-z0-9+.-]*://|mailto:)[^\s<>"]+)`,
  String.raw`(?<!${emailLocal})${emailLocal}+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*`,
  String.raw`(?<bareWeb>(?<![\p{L}\p{N}.-])(?:[\p{L}\p{N}-]{1,63}\.){1,126}(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})(?:[:/?#][^\s<>"]*)?(?![\p{L}\p{N}-]))`,
  String.raw`\[#\w[\w-]*\]|#[a-z0-9][\w-]*|\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b|\b[a-z][a-z0-9]*-\d[\w-]*|\b(?:ticket|case|incident|ref(?:erence)?)\s+(?:id(?:\s*[:=])?\s*)?[a-z]*\d[\w-]*\b`,
  String.raw`(?:\p{Nd}{2,4}年)?\p{Nd}{1,2}月\p{Nd}{1,2}[日号]`,
  String.raw`(?<amount>${currencyPrefix}\s*${amountDigits}|${amountDigits}\s*${currencySuffix})`,
  String.raw`(?<time>\p{Nd}{1,2}(?:\s*:\s*\p{Nd}{2}(?:\s*:\s*\p{Nd}{2})?(?:\s*${meridiem})?|\s*${meridiem})${wordEnd}(?![.,:/–-]\p{Nd}|[%‰]))`,
  String.raw`(?<written>${numberWord}(?:[ \t-]+(?:and[ \t]+)?${numberWord})*)(?<units>[ \t]+${currencySuffix})?`,
  digits,
  String.raw`(?<word>[\p{L}\p{M}]+)`,
].join("|"), "giu");

function addFact(counts: Map<string, number>, fact: string) {
  counts.set(fact, (counts.get(fact) ?? 0) + 1);
}

function extractFacts(text: string) {
  const hard = new Map<string, number>();
  const words = new Map<string, number>();
  const other = new Map<string, number>();
  for (const match of text.matchAll(factTokens)) {
    const { web, bareWeb, amount, time, written, units, word } = match.groups!;
    const value = match[0].toLowerCase();
    if (web || bareWeb) {
      const address = trimEmailUrlPunctuation(match[0]);
      const authority = /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:)?[^/?#]*/i.exec(address)![0];
      addFact(hard, authority.toLowerCase() + address.slice(authority.length));
    } else if (amount || time) {
      addFact(hard, value.replace(/\s/g, ""));
    } else if (written && !units) {
      const numbers = value.split(/[ \t-]+/).filter((part) => part !== "and");
      if (numbers.length > 1 || numbers[0] !== "one") {
        for (const number of numbers) addFact(words, number);
      }
    } else if (word) {
      addFact(wordFact.test(word) ? words : other, value);
    } else {
      addFact(hard, written ? value.replace(/\s+/g, " ") : value);
    }
  }
  return { hard, words, other };
}

function isMinorSpellingChange(original: string, corrected: string): boolean {
  if (Math.abs(original.length - corrected.length) > 1) return false;
  const [shorter, longer] = original.length <= corrected.length ? [original, corrected] : [corrected, original];
  let index = 0;
  while (index < shorter.length && shorter[index] === longer[index]) index++;
  if (shorter.length < longer.length) return shorter.slice(index) === longer.slice(index + 1);
  if (shorter.slice(index + 1) === longer.slice(index + 1)) return true;
  return shorter[index] === longer[index + 1] && shorter[index + 1] === longer[index] &&
    shorter.slice(index + 2) === longer.slice(index + 2);
}

export function preservesWritingFacts(original: string, edited: string): boolean {
  const before = extractFacts(original);
  const after = extractFacts(edited);
  if (before.hard.size !== after.hard.size) return false;
  for (const [fact, count] of before.hard) {
    if (after.hard.get(fact) !== count) return false;
  }
  for (const [fact, count] of before.words) {
    if ((after.words.get(fact) ?? 0) < count) return false;
  }

  // Only words removed by the edit can account for newly recognized facts.
  // The number of possible word facts and their lengths are fixed.
  for (const [fact, count] of after.words) {
    let additions = count - (before.words.get(fact) ?? 0);
    if (additions <= 0) continue;
    for (const [word, occurrences] of before.other) {
      const remaining = after.other.get(word) ?? 0;
      if (occurrences <= remaining || !isMinorSpellingChange(word, fact)) continue;
      const used = Math.min(additions, occurrences - remaining);
      before.other.set(word, occurrences - used);
      additions -= used;
      if (!additions) break;
    }
    if (additions) return false;
  }
  return true;
}

function responseBlocks(value: unknown): Map<number, string | null> {
  const result = new Map<number, string | null>();
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("blocks" in value) ||
    !Array.isArray(value.blocks) || value.blocks.length > 4096) return result;
  let responseLength = 0;
  for (const block of value.blocks) {
    if (!block || typeof block !== "object" || !Number.isSafeInteger(block.number)) continue;
    if (typeof block.text === "string" && (responseLength += block.text.length) > 384 * 1024) return new Map();
    const valid = Object.keys(block).length === 2 && typeof block.text === "string" &&
      block.text.length <= MAX_REPLY_TEXT * 6 && !/[\r\u0000]/.test(block.text);
    result.set(block.number, !result.has(block.number) && valid ? block.text : null);
  }
  return result;
}

function parseFormatted(template: ReturnType<typeof paragraphTemplate>, response: string): Inline[] | null {
  const segments = response.split(/(<[^<>]*>)/);
  // Tags must match the template exactly. Each gap belongs to its original marks.
  const groups: { tag: string; nodes: TextNode[]; text: string }[] = [{ tag: "", nodes: [], text: "" }];
  for (const part of template.parts) {
    if (typeof part === "string") groups.push({ tag: part, nodes: [], text: "" });
    else {
      const group = groups.at(-1)!;
      group.nodes.push(part.node);
      group.text += part.text;
    }
  }
  if (segments.length !== groups.length * 2 - 1) return null;
  const content: Inline[] = [];
  for (const [index, group] of groups.entries()) {
    if (index && segments[index * 2 - 1] !== group.tag) return null;
    const raw = segments[index * 2];
    if (/[<>]|&(?!(?:amp|lt|gt);)/.test(raw) || (!group.nodes.length && raw)) return null;
    const text = decodeText(raw);
    if (text.split("\n").length !== group.text.split("\n").length) return null;
    if (group.tag === "<br/>") content.push({ type: "hardBreak" });
    if (text === group.text) content.push(...group.nodes);
    else {
      const original = group.nodes[0];
      if (!original || (original.marks?.length && (!text || (!!group.text.trim() && !text.trim())))) return null;
      if (text) content.push({ ...original, text });
    }
  }
  return content;
}

export function rebuildWritingDocument(document: ReplyDocument, response: unknown, plainResponse?: unknown) {
  const blocks = responseBlocks(response);
  const plainBlocks = responseBlocks(plainResponse);
  const retry: WritingBlock[] = [];
  let number = 0;
  let accepted = 0;
  let kept = 0;
  let oversizedBlock = false;
  const rebuilt = mapParagraphs(document, (paragraph) => {
    number++;
    const template = paragraphTemplate(paragraph);
    if (!template.plainText.trim()) return paragraph;
    const candidate = blocks.get(number);
    let content = typeof candidate === "string" ? parseFormatted(template, candidate) : null;
    if (!content && template.canRetry) {
      retry.push({ number, text: template.plainText });
      const plain = plainBlocks.get(number);
      if (typeof plain === "string") {
        const lines = plain.split("\n");
        if (lines.length === template.lineBreaks.length + 1) {
          const tagged = lines.map((line, index) => escapeText(line) +
            (index === lines.length - 1 ? "" : template.lineBreaks[index] ? "<br/>" : "\n")).join("");
          content = parseFormatted(template, tagged);
        }
      }
    }
    if (!content) {
      kept++;
      return paragraph;
    }
    const text = content.map((node) => node.type === "text" ? node.text : "\n").join("");
    if (text.length > MAX_REPLY_TEXT) {
      oversizedBlock = true;
      return paragraph;
    }
    const markup = (value: string) => value.match(/<[^<>]*>/g)?.join("\n") ?? "";
    if (text === template.plainText) return paragraph;
    if (!text.trim() || markup(text) !== markup(template.plainText) || !preservesWritingFacts(template.plainText, text)) {
      kept++;
      return paragraph;
    }
    accepted++;
    return { ...paragraph, content };
  });
  const tooLong = oversizedBlock || (accepted > 0 && replyDocumentToText(rebuilt).length > MAX_REPLY_TEXT);
  if (tooLong) return { document, changed: false, kept, retry, tooLong };
  if (accepted && validateReplyDocument(rebuilt)) return { document: rebuilt, changed: true, kept, retry };
  return { document, changed: false, kept: kept + accepted, retry };
}
