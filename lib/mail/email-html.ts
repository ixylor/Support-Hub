import { MAX_MESSAGE_PICTURE_BYTES, MAX_MESSAGE_PICTURES, normalizeContentId } from "./inline-picture";

const ALLOWED_TAGS = new Set([
  "a", "b", "blockquote", "br", "caption", "center", "code", "dd", "div", "dl",
  "dt", "em", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img",
  "li", "ol", "p", "pre", "s", "small", "span", "strong", "sub", "sup",
  "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul",
]);
const DROP_TAGS = new Set(["script", "style", "iframe", "object", "embed", "template", "textarea", "select", "button", "noscript", "title"]);
const ATTRIBUTES = ["alt", "title", "dir", "lang", "align", "valign", "bgcolor", "color", "face", "size", "border", "cellpadding", "cellspacing", "width", "height", "colspan", "rowspan"];
const STYLE_PROPERTIES = /^(?:color|background-color|font(?:-family|-size|-style|-weight)?|line-height|letter-spacing|text-align|text-indent|text-decoration(?:-line|-color)?|list-style-type|list-style-position|tab-size|vertical-align|white-space|width|max-width|height|max-height|padding(?:-(?:top|right|bottom|left))?|margin(?:-(?:top|right|bottom|left))?|border(?:-(?:top|right|bottom|left|color|style|width|radius))?|border-collapse|border-spacing)$/;
const LIST_ATTRIBUTES: Record<string, string[]> = {
  ol: ["start", "type", "reversed"],
  ul: ["type"],
  li: ["type", "value"],
};
const MAX_STYLESHEET_SIZE = 64 * 1024;
const MAX_RULES = 256;
const MAX_STYLED_ELEMENTS = 2000;
const SIMPLE_SELECTOR = /^(?:[a-z][\w-]*|\*)?(?:[.#][\w-]+)*$/i;

function safeDeclarations(style: CSSStyleDeclaration) {
  return Array.from(style).flatMap((property) => {
    const value = style.getPropertyValue(property);
    return STYLE_PROPERTIES.test(property) && /^[\w ,.#%()+/'"-]+$/.test(value) && !/(?:url|image|var)\s*\(/i.test(value)
      ? [{ property, value, important: style.getPropertyPriority(property) === "important" }] : [];
  });
}

function inlineEmailStyles(body: DocumentFragment, doc: Document) {
  const styles = body.querySelectorAll("style");
  if (!styles.length || styles.length > MAX_RULES) return;
  let size = 0;
  for (const style of styles) {
    size += style.textContent?.length ?? 0;
    if (size > MAX_STYLESHEET_SIZE) return;
  }
  const walker = body.ownerDocument.createTreeWalker(body, 1);
  for (let count = 0; walker.nextNode(); count++) {
    if (count >= MAX_STYLED_ELEMENTS) return;
  }

  const declarations: { selector: string; specificity: number[]; order: number; property: string; value: string; important: boolean }[] = [];
  let order = 0;
  try {
    const Sheet = doc.defaultView?.CSSStyleSheet;
    if (!Sheet) return;
    // A constructed sheet is never adopted. Its rules cannot load resources.
    const sheet = new Sheet();
    for (const style of styles) {
      if (style.namespaceURI !== "http://www.w3.org/1999/xhtml" || style.getAttribute("media")?.trim()) continue;
      sheet.replaceSync(style.textContent ?? "");
      for (const rule of Array.from(sheet.cssRules)) {
        if (++order > MAX_RULES) return;
        if (rule.type !== 1) continue;
        const { selectorText, style } = rule as CSSStyleRule;
        const properties = safeDeclarations(style);
        if (!properties.length || selectorText.length > 512) continue;
        for (const candidate of selectorText.split(",")) {
          const selector = candidate.trim();
          const parts = selector.replace(/\s*>\s*/g, ">").split(/>|\s+/);
          if (parts.length > 4 || !parts.every((part) => part && SIMPLE_SELECTOR.test(part))) continue;
          const specificity = [
            (selector.match(/#/g) ?? []).length,
            (selector.match(/\./g) ?? []).length,
            parts.filter((part) => /^[a-z]/i.test(part)).length,
          ];
          for (const property of properties) declarations.push({ selector, specificity, order, ...property });
          if (declarations.length > MAX_RULES * 8) return;
        }
      }
    }
  } catch {
    return;
  }

  declarations.sort((a, b) => Number(a.important) - Number(b.important) ||
    a.specificity[0] - b.specificity[0] || a.specificity[1] - b.specificity[1] ||
    a.specificity[2] - b.specificity[2] || a.order - b.order);
  const matches = new Map<string, NodeListOf<HTMLElement>>();
  const inline = new Map<HTMLElement, CSSStyleDeclaration>();
  let applications = 0;
  for (const { selector, property, value } of declarations) {
    if (!matches.has(selector)) {
      try {
        matches.set(selector, body.querySelectorAll<HTMLElement>(selector));
      } catch {
        continue;
      }
    }
    for (const element of matches.get(selector)!) {
      if (++applications > 20000) return;
      if (!element.style || !ALLOWED_TAGS.has(element.localName)) continue;
      if (!inline.has(element)) inline.set(element, body.ownerDocument.createElement("span").style);
      inline.get(element)!.setProperty(property, value);
    }
  }
  for (const [element, merged] of inline) {
    for (const { property, value } of safeDeclarations(element.style)) merged.setProperty(property, value);
    element.setAttribute("style", merged.cssText);
  }
}

export const EMAIL_CSP = "default-src 'none'; img-src https: data: cid:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
export const EMAIL_STYLE = [
  ":host{all:initial;display:block;color-scheme:light}",
  ".email-body{display:flow-root;padding:12px 16px;background:#fff;color:#202124;font:14px/1.55 system-ui,sans-serif;overflow-wrap:anywhere;text-align:start;box-sizing:border-box}",
  ".email-body *, .email-body *::before, .email-body *::after{box-sizing:border-box}",
  ".email-body img{max-width:100%!important;height:auto}",
  ".email-body table,.email-body pre{max-width:100%!important}",
  ".email-body pre{white-space:pre-wrap}",
  ".email-body a{color:#154e9c;text-decoration:underline}",
  ".email-body .picture-placeholder{display:inline-flex;vertical-align:middle;flex-direction:column;align-items:center;justify-content:center;max-width:100%!important;overflow:hidden;background:#f3f4f6;color:#4b5563;font:12px/1.3 system-ui,sans-serif;text-align:center}",
  ".email-body .picture-failed{min-width:min(100%,8rem);min-height:2.8em;overflow:visible}",
  ".email-body .picture-retry{color:#154e9c;text-decoration:underline}",
].join("");

function safeUrl(value: string, image: boolean): string | null {
  if (image && /^cid:/i.test(value.trim())) return value.trim();
  try {
    const url = new URL(value);
    if (image) {
      if (url.protocol === "https:") return url.href;
      return /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(value) ? value : null;
    }
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function copySafe(node: Node, parent: Node, doc: Document) {
  if (node.nodeType === 3) {
    parent.appendChild(doc.createTextNode(node.textContent ?? ""));
    return;
  }
  if (node.nodeType !== 1) return;
  const source = node as HTMLElement;
  const tag = source.localName;
  if (source.namespaceURI !== "http://www.w3.org/1999/xhtml" || DROP_TAGS.has(tag)) return;

  let destination = parent;
  if (ALLOWED_TAGS.has(tag)) {
    const element = doc.createElement(tag);
    for (const name of [...ATTRIBUTES, ...(LIST_ATTRIBUTES[tag] ?? [])]) {
      const value = source.getAttribute(name);
      if (value !== null) element.setAttribute(name, value);
    }
    for (const { property, value } of safeDeclarations(source.style)) {
      element.style.setProperty(property, value);
    }
    if (tag === "a") {
      const href = safeUrl(source.getAttribute("href") ?? "", false);
      if (href) {
        element.setAttribute("href", href);
        element.setAttribute("target", "_blank");
        element.setAttribute("rel", "noopener noreferrer");
      }
    }
    if (tag === "img") {
      const src = safeUrl(source.getAttribute("src") ?? "", true);
      element.setAttribute("referrerpolicy", "no-referrer");
      if (src) element.setAttribute("src", src);
    }
    parent.appendChild(element);
    destination = element;
  }
  for (const child of Array.from(source.childNodes)) copySafe(child, destination, doc);
}

function sanitizedMarkup(fragment: DocumentFragment, doc: Document) {
  // Template contents stay inert while markup is assembled.
  const template = doc.createElement("template");
  for (const child of Array.from(fragment.childNodes)) copySafe(child, template.content, template.content.ownerDocument);
  return template.innerHTML;
}

export function splitEmailHtml(html: string, doc: Document): { visible: string; quoted: string | null } {
  const template = doc.createElement("template");
  // Parsing in an inert template prevents requests from discarded elements.
  template.innerHTML = html;
  const body = template.content;
  inlineEmailStyles(body, doc);
  const quoted = doc.createDocumentFragment();
  const markers = body.querySelectorAll("blockquote, .gmail_quote, .gmail_attr, #divRplyFwdMsg, #appendonsend, a, p, div");
  for (const element of markers) {
    if (!body.contains(element)) continue;
    const outlookBoundary = element.matches("#divRplyFwdMsg, #appendonsend");
    const mobileFooter = /^(?:Get Outlook for (?:Android|iOS)|Sent from my (?:iPhone|iPad|Android))$/i.test(element.textContent?.trim() ?? "");
    if (outlookBoundary || mobileFooter) {
      const range = body.ownerDocument.createRange();
      range.setStartBefore(element);
      range.setEnd(body, body.childNodes.length);
      quoted.appendChild(range.extractContents());
      break;
    }
    if (element.matches("blockquote, .gmail_quote, .gmail_attr")) quoted.appendChild(element);
  }
  const visible = sanitizedMarkup(body, doc);
  const history = sanitizedMarkup(quoted, doc);
  if (!visible.replace(/<[^>]*>|&nbsp;/gi, "").trim() && !visible.includes("<img")) {
    return { visible: history, quoted: null };
  }
  return { visible, quoted: history || null };
}

export function decodeLegacyEmailText(text: string, doc: Document): string {
  const textarea = doc.createElement("textarea");
  textarea.innerHTML = text.replace(/&(?!(?:[a-z][a-z0-9]+|#\d+|#x[\da-f]+);)/gi, "&amp;").replaceAll("<", "&lt;");
  return textarea.textContent ?? text;
}

export function emailDocument(markup: string): string {
  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="' + EMAIL_CSP + '">' +
    '<meta name="referrer" content="no-referrer">' +
    '<style>html,body{margin:0;color-scheme:light}' + EMAIL_STYLE + '</style>' +
    '</head><body><div class="email-body">' + markup + '</div></body></html>';
}

export type PictureResult =
  | { kind: "ready"; dataUrl: string; attachmentIds: string[] }
  | { kind: "failed"; reason: string };

function cidImages(root: DocumentFragment) {
  return Array.from(root.querySelectorAll<HTMLImageElement>("img[src]")).flatMap((image) => {
    const src = image.getAttribute("src") ?? "";
    return /^cid:/i.test(src) ? [{ image, id: normalizeContentId(src.slice(4)) }] : [];
  });
}

export function emailPictureIds(markup: string, doc: Document): string[] {
  const template = doc.createElement("template");
  template.innerHTML = markup;
  return [...new Set(cidImages(template.content).slice(0, MAX_MESSAGE_PICTURES).flatMap(({ id }) => id ? [id] : []))];
}

export type PictureAction = { slot: number; kind: "open" | "retry"; id: string; label: string };

export function renderEmailPictures(
  markup: string, doc: Document, pictures: ReadonlyMap<string, PictureResult>, requested: ReadonlySet<string>,
): { markup: string; actions: PictureAction[] } {
  const template = doc.createElement("template");
  template.innerHTML = markup;
  const actions: PictureAction[] = [];
  const owner = template.content.ownerDocument;
  let embedded = 0;
  for (const [slot, { image, id }] of cidImages(template.content).entries()) {
    const picture = id ? pictures.get(id) : undefined;
    const alt = image.alt.trim();
    const limited = slot >= MAX_MESSAGE_PICTURES || (picture?.kind === "ready" &&
      embedded + picture.dataUrl.length > Math.ceil(MAX_MESSAGE_PICTURE_BYTES / 3) * 4 + MAX_MESSAGE_PICTURES * 32);
    if (!limited && id && picture?.kind === "ready") {
      embedded += picture.dataUrl.length;
      image.src = picture.dataUrl;
      image.dataset.pictureAction = String(slot);
      actions.push({ slot, kind: "open", id, label: alt || "Email picture" });
      continue;
    }
    const placeholder = owner.createElement("span");
    placeholder.className = "picture-placeholder";
    placeholder.style.cssText = image.style.cssText;
    const width = image.getAttribute("width") ?? "";
    const height = image.getAttribute("height") ?? "";
    const dimension = (value: string) => /^\d{1,5}%?$/.test(value) ? value.endsWith("%") ? value : `${value}px` : "";
    placeholder.style.width ||= dimension(width) || "10rem";
    placeholder.style.height ||= dimension(height);
    const pixelWidth = /^(\d+(?:\.\d+)?)px$/.exec(placeholder.style.width)?.[1];
    const pixelHeight = /^(\d+(?:\.\d+)?)px$/.exec(placeholder.style.height)?.[1];
    if (Number(pixelWidth) > 0 && Number(pixelHeight) > 0) {
      placeholder.style.aspectRatio = `${pixelWidth} / ${pixelHeight}`;
      placeholder.style.height = "auto";
    }
    if (limited || !id || !requested.has(id) || picture?.kind === "failed") {
      placeholder.classList.add("picture-failed");
      placeholder.title = picture?.kind === "failed" ? picture.reason : !id ? "Invalid picture reference." : "Picture limit reached.";
      placeholder.textContent = alt || "Picture unavailable";
      if (!limited && id && requested.has(id)) {
        const retry = owner.createElement("span");
        retry.className = "picture-retry";
        retry.textContent = "Try again";
        retry.dataset.pictureAction = String(slot);
        actions.push({ slot, kind: "retry", id, label: `Try again: ${alt || "Picture unavailable"}` });
        placeholder.append(retry);
      }
    } else {
      if (!placeholder.style.height && !placeholder.style.aspectRatio) placeholder.style.height = "1.6em";
      placeholder.setAttribute("role", "status");
      placeholder.setAttribute("aria-label", "Loading picture");
    }
    image.replaceWith(placeholder);
  }
  return { markup: template.innerHTML, actions };
}
