import { describe, expect, it } from "vitest";
import { comparableMailText, htmlToText } from "./html-to-text";
import {
  isReplyLink, replyDocumentFromText, replyDocumentToHtml, replyDocumentToText, validateReplyDocument,
} from "./reply-document";

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const documentWith = (...content: unknown[]) => ({ type: "doc", content });
const link = (href: string) => ({ type: "link", attrs: { href } });
const marked = (text: string, ...marks: unknown[]) => ({ type: "paragraph", content: [{ type: "text", text, marks }] });
const item = (...content: unknown[]) => ({ type: "listItem", content });
const formatted = documentWith(
  { ...marked("  A < B & C  ", { type: "bold" }, { type: "italic" }, { type: "underline" }, { type: "strike" }), attrs: { indent: 2 } },
  { type: "blockquote", content: [marked("Help", link('https://example.test/?a=1&b="two"'))] },
  {
    type: "orderedList", attrs: { start: 3 }, content: [
      item(paragraph("Open settings"), { type: "bulletList", content: [item(paragraph("Choose alerts"))] }),
      item(paragraph("Save")),
    ],
  },
  { type: "paragraph" },
  { type: "paragraph", content: [{ type: "text", text: "\tThanks" }, { type: "hardBreak" }, { type: "text", text: "Support" }] },
);

describe("reply document validation", () => {
  it("accepts the supported schema and link schemes", () => {
    expect(validateReplyDocument(formatted)).toBe(formatted);
    expect(["http://example.test", "HTTPS://example.test/docs", "mailto:user@example.test"].every(isReplyLink)).toBe(true);
  });

  it.each<[string, unknown]>([
    ["script node", documentWith({ type: "script", text: "alert(1)" })],
    ["inline at the root", documentWith({ type: "text", text: "Hello" })],
    ["list without list items", documentWith({ type: "bulletList", content: [paragraph("Hello")] })],
    ["item without an opening paragraph", documentWith({ type: "bulletList", content: [item({ type: "blockquote", content: [paragraph("Hello")] })] })],
    ["duplicate mark", documentWith(marked("Hi", { type: "bold" }, { type: "bold" }))],
    ["unknown mark", documentWith(marked("Hi", { type: "textStyle" }))],
    ["arbitrary HTML attributes", documentWith({ ...paragraph("Hi"), attrs: { indent: 1, onclick: "alert(1)" } })],
    ["prototype key", JSON.parse('{"type":"doc","content":[{"type":"paragraph","__proto__":{"type":"script"}}]}')],
    ["noninteger indentation", documentWith({ ...paragraph("Hi"), attrs: { indent: 1.5 } })],
    ["invalid numbering", documentWith({ type: "orderedList", attrs: { start: "3" }, content: [item(paragraph("Hello"))] })],
    ["link attributes", documentWith(marked("Hi", { type: "link", attrs: { href: "https://example.test", target: "_top" } }))],
    ...["javascript:alert(1)", "java\tscript:alert(1)", "//example.test", "data:text/html,hi", "https://", "file:///tmp/example"].map(
      (href): [string, unknown] => [href, documentWith(marked("Hi", link(href)))],
    ),
    ["oversized text", documentWith(paragraph("a".repeat(20_001)))],
    ["too many nodes", documentWith(...Array.from({ length: 4097 }, () => ({ type: "paragraph" })))],
    ["too deep", documentWith(Array.from({ length: 25 }).reduce<unknown>((content) => ({ type: "blockquote", content: [content] }), paragraph("Hi")))],
    ["oversized JSON", documentWith(...Array.from({ length: 160 }, () => marked("é", link("https://example.test/" + "é".repeat(1000)))))],
  ])("rejects %s", (_name, document) => {
    expect(validateReplyDocument(document)).toBeNull();
  });
});

describe("formatted reply renderers", () => {
  it("renders a canonical text body with list starts, nested items, blank lines, and typed whitespace", () => {
    expect(replyDocumentToText(validateReplyDocument(formatted)!))
      .toBe("  A < B & C  \nHelp\n3. Open settings\n  - Choose alerts\n4. Save\n\n\tThanks\nSupport");
    expect(replyDocumentToText(replyDocumentFromText("\n  First\nLast  \n\n"))).toBe("\n  First\nLast  \n\n");
  });

  it("renders escaped email HTML with inline marks and layout", () => {
    const html = replyDocumentToHtml(validateReplyDocument(formatted)!);
    expect(html).toContain('<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.5">');
    expect(html).toContain('<p style="margin:0;margin-left:48px">');
    expect(html).toContain('<s style="text-decoration:line-through"><u style="text-decoration:underline"><em style="font-style:italic"><strong style="font-weight:bold">');
    expect(html).toContain("&nbsp;&nbsp;A &lt; B &amp; C&nbsp;&nbsp;");
    expect(html).toContain('href="https://example.test/?a=1&amp;b=&quot;two&quot;"');
    expect(html).toContain('<ol start="3" style="margin-top:0;margin-bottom:0">');
    expect(html).toContain('<ul style="margin-top:0;margin-bottom:0">');
    expect(html).toContain("&nbsp;&nbsp;&nbsp;&nbsp;Thanks<br>Support");
    expect(replyDocumentToHtml(replyDocumentFromText("<img src=x onerror=alert(1)>"))).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("links bare addresses with the same punctuation and escaping as plain email text", () => {
    const text = "See (http://example.test/help), then https://example.test/?a=1&b=2<details>.";
    const html = replyDocumentToHtml(replyDocumentFromText(text));
    expect(html).toContain('(<a href="http://example.test/help">http://example.test/help</a>),');
    expect(html).toContain('<a href="https://example.test/?a=1&amp;b=2">https://example.test/?a=1&amp;b=2</a>&lt;details&gt;.');
    expect(htmlToText(html)).toBe(text);
  });

  it("links bold addresses and preserves existing link marks without adding another anchor", () => {
    const document = validateReplyDocument(documentWith(
      marked("https://example.test/bold.", { type: "bold" }),
      marked("https://example.test/label", { type: "bold" }, link("https://example.test/target")),
      { type: "paragraph", content: [
        { type: "text", text: "https://", marks: [{ type: "italic" }] },
        { type: "text", text: "example.test/<path>&" },
      ] },
    ))!;
    const html = replyDocumentToHtml(document);
    expect(html).toContain('<strong style="font-weight:bold"><a href="https://example.test/bold">https://example.test/bold</a>.</strong>');
    expect(html).toContain('<a href="https://example.test/target" style="text-decoration:underline"><strong style="font-weight:bold">https://example.test/label</strong></a>');
    expect(html).toContain('<em style="font-style:italic">https://</em>example.test/&lt;path&gt;&amp;');
    expect(html.match(/<a /g)).toHaveLength(2);
  });

  it.each([false, true])("matches Outlook's extracted text with history trimming set to %s", (stopAtQuotedHistory) => {
    const document = validateReplyDocument(formatted)!;
    const html = replyDocumentToHtml(document).replace(' start="3"', "") +
      (stopAtQuotedHistory ? "<blockquote>Earlier correspondence</blockquote>" : "");
    expect(comparableMailText(htmlToText(html, { stopAtQuotedHistory })))
      .toBe(comparableMailText(replyDocumentToText(document)));
  });
});

describe("plain text reply documents", () => {
  it("builds lists between paragraphs with nested items, mixed markers, and number jumps", () => {
    const original = "Start here.\n\n3. Open settings\n\t* Choose alerts\n\t  8) Read details\n\t  10. Confirm\n4) Apply\n7. Save\n- Keep the receipt\n\nDone.";
    const document = replyDocumentFromText(original);
    expect(validateReplyDocument(document)).toBe(document);
    expect(document.content.map(({ type }) => type)).toEqual([
      "paragraph", "paragraph", "orderedList", "orderedList", "bulletList", "paragraph", "paragraph",
    ]);
    const html = replyDocumentToHtml(document);
    expect(html).toMatch(/<ol start="3"[^>]*><li><p[^>]*>Open settings<\/p><ul[^>]*><li><p[^>]*>Choose alerts<\/p>/);
    expect(html).toContain('<ol start="8"');
    expect(html).toContain('<ol start="10"');
    expect(html).toContain('<ol start="7"');
    expect(replyDocumentToText(document)).toBe(
      "Start here.\n\n3. Open settings\n  - Choose alerts\n    8. Read details\n    10. Confirm\n4. Apply\n7. Save\n- Keep the receipt\n\nDone.",
    );
    expect(comparableMailText(replyDocumentToText(document))).toBe(comparableMailText(original));
  });

  it("falls back to prose for a list beyond the depth limit", () => {
    const deepList = Array.from({ length: 13 }, (_, depth) => " ".repeat(depth) + "- Item").join("\n");
    const original = deepList + "\n\n- Another list";
    const document = replyDocumentFromText(original);
    expect(validateReplyDocument(document)).toBe(document);
    expect(document.content[0].type).toBe("paragraph");
    expect(document.content.at(-1)?.type).toBe("bulletList");
    expect(replyDocumentToText(document)).toBe(original);
  });

  it.each(["- Item\n".repeat(1500), "\n".repeat(4500) + "Done."])(
    "preserves text when the structure exceeds the node budget (%#)",
    (original) => {
      const document = replyDocumentFromText(original);
      expect(validateReplyDocument(document)).toBe(document);
      expect(document.content.every(({ type }) => type === "paragraph")).toBe(true);
      expect(replyDocumentToText(document)).toBe(original);
    },
  );
});
