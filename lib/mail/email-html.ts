const ALLOWED_TAGS = new Set([
  "a", "b", "blockquote", "br", "caption", "center", "code", "dd", "div", "dl",
  "dt", "em", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img",
  "li", "ol", "p", "pre", "s", "small", "span", "strong", "sub", "sup",
  "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul",
]);
const DROP_TAGS = new Set(["script", "style", "iframe", "object", "embed", "template", "textarea", "select", "button", "noscript", "title"]);
const ATTRIBUTES = ["alt", "title", "dir", "lang", "align", "valign", "bgcolor", "color", "face", "size", "border", "cellpadding", "cellspacing", "width", "height", "colspan", "rowspan"];
const STYLE_PROPERTIES = /^(?:color|background-color|font(?:-family|-size|-style|-weight)?|line-height|letter-spacing|text-align|text-decoration(?:-line|-color)?|vertical-align|white-space|width|max-width|height|max-height|padding(?:-(?:top|right|bottom|left))?|margin(?:-(?:top|right|bottom|left))?|border(?:-(?:top|right|bottom|left|color|style|width|radius))?|border-collapse|border-spacing)$/;

export const EMAIL_CSP = "default-src 'none'; img-src https: data: cid:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
export const EMAIL_STYLE = [
  ":host{all:initial;display:block;color-scheme:light}",
  ".email-body{display:flow-root;padding:12px 16px;background:#fff;color:#202124;font:14px/1.55 system-ui,sans-serif;overflow-wrap:anywhere;text-align:start;box-sizing:border-box}",
  ".email-body *, .email-body *::before, .email-body *::after{box-sizing:border-box}",
  ".email-body img{max-width:100%!important;height:auto}",
  ".email-body table,.email-body pre{max-width:100%!important}",
  ".email-body pre{white-space:pre-wrap}",
  ".email-body a{color:#154e9c;text-decoration:underline}",
].join("");

function safeUrl(value: string, image: boolean): string | null {
  try {
    const url = new URL(value);
    if (image) {
      if (url.protocol === "https:" || url.protocol === "cid:") return url.href;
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
    for (const name of ATTRIBUTES) {
      const value = source.getAttribute(name);
      if (value !== null) element.setAttribute(name, value);
    }
    for (const property of Array.from(source.style)) {
      const value = source.style.getPropertyValue(property);
      if (STYLE_PROPERTIES.test(property) && /^[\w ,.#%()+/'"-]+$/.test(value) && !/(?:url|image|var)\s*\(/i.test(value)) {
        element.style.setProperty(property, value);
      }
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
