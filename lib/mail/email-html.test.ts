import { describe, expect, it, vi } from "vitest";
import { decodeLegacyEmailText, emailDocument, EMAIL_CSP, splitEmailHtml } from "./email-html";

describe("email HTML", () => {
  it("decodes legacy named entities while preserving literal markup and ampersands", () => {
    expect(decodeLegacyEmailText("&ldquo;Hi&rdquo;&nbsp;&lt;support@example.test&gt; <script> A&not B", document))
      .toBe("“Hi”\u00a0<support@example.test> <script> A&not B");
  });

  it("keeps formatting and collapses Gmail history and blockquotes", () => {
    const result = splitEmailHtml('<p><strong>New</strong></p><div class="gmail_quote">Previous</div><blockquote>Quoted</blockquote><p>After</p>', document);
    expect(result.visible).toBe("<p><strong>New</strong></p><p>After</p>");
    expect(result.quoted).toContain("Previous");
    expect(result.quoted).toContain("Quoted");
  });

  it.each(["divRplyFwdMsg", "appendonsend"])("collapses everything after %s across wrappers", (id) => {
    const result = splitEmailHtml(`<div><p>New</p><div id="${id}">From: Support</div></div><p>Earlier</p>`, document);
    expect(result.visible).toBe("<div><p>New</p></div>");
    expect(result.quoted).toContain("Earlier");
  });

  it("puts an Outlook mobile footer behind the toggle", () => {
    const result = splitEmailHtml('<p>New</p><div><a href="https://example.test">Get Outlook for Android</a></div><p>Previous</p>', document);
    expect(result.visible).toBe("<p>New</p>");
    expect(result.quoted).toContain("Get Outlook for Android");
    expect(result.quoted).toContain("Previous");
  });

  it("keeps a bare forwarded message visible", () => {
    expect(splitEmailHtml("<blockquote><p>Original message</p></blockquote>", document)).toEqual({
      visible: "<blockquote><p>Original message</p></blockquote>", quoted: null,
    });
  });

  it("applies message styles in cascade order before separating quoted history", () => {
    const html = '<style>p.MsoNormal { margin:0cm; color:blue; text-indent:2em } p { color:orange } ' +
      '.thread > p { color:green } ul, ol { list-style-position:inside; list-style-type:square }</style>' +
      '<style>p.MsoNormal { color:purple } .tabs { tab-size:4 }</style>' +
      '<div class="thread"><p class="MsoNormal tabs" style="color:red">First</p></div>' +
      '<blockquote><p class="MsoNormal">Earlier</p></blockquote>' +
      '<ol start="7" type="a" reversed><li value="9">Item</li></ol><p start="5" type="a" value="3" reversed>Last</p>';
    const { visible, quoted } = splitEmailHtml(html, document);
    const template = document.createElement("template");
    template.innerHTML = visible + quoted;
    const [first, last, earlier] = template.content.querySelectorAll("p");
    expect(first.style.margin).toMatch(/^0(?:cm|px)?$/);
    expect(first.style.textIndent).toBe("2em");
    expect(first.style.color).toBe("red");
    expect(first.style.getPropertyValue("tab-size")).toBe("4");
    expect(earlier.style.color).toBe("purple");
    expect(last.getAttributeNames()).toEqual(["style"]);
    expect(template.content.querySelector("ol")?.outerHTML).toContain('start="7" type="a" reversed=""');
    expect(template.content.querySelector("ol")?.style.listStylePosition).toBe("inside");
    expect(template.content.querySelector("ol")?.style.listStyleType).toBe("square");
    expect(template.content.querySelector("li")?.getAttribute("value")).toBe("9");
  });

  it("discards at-rules, pseudo selectors, invalid selectors and resource values", () => {
    const result = splitEmailHtml(
      '<style>@import "https://example.test/import"; @font-face {font-family:x;src:url(https://example.test/font)} ' +
      '@media all {p {color:red}} p:hover {color:orange} p > > span {color:yellow} ' +
      'p {font-family:url(https://example.test/font);background-image:url(https://example.test/bg);position:fixed;color:green}</style>' +
      '<p><span>Hello</span></p>', document);
    expect(result.visible).toBe('<p style="color: green;"><span>Hello</span></p>');
  });

  it.each([
    " ".repeat(65537) + "p { color:red }",
    "p { color:red }".repeat(257),
  ])("limits stylesheet parsing and application", (css) => {
    expect(splitEmailHtml('<style>' + css + '</style><p style="color:blue">Hello</p>', document).visible)
      .toBe('<p style="color: blue;">Hello</p>');
  });

  it("keeps safe inline styles if the stylesheet parser is unavailable", () => {
    const parser = vi.spyOn(CSSStyleSheet.prototype, "replaceSync").mockImplementation(() => { throw new Error("Unavailable"); });
    try {
      expect(splitEmailHtml('<style>p {color:red}</style><p style="text-indent:1em">Hi</p>', document).visible)
        .toBe('<p style="text-indent: 1em;">Hi</p>');
    } finally {
      parser.mockRestore();
    }
  });

  it("removes active content and unsafe URLs from the measured and framed markup", () => {
    const result = splitEmailHtml(
      '<base href="https://example.test"><meta http-equiv="refresh" content="0"><svg><a href="https://example.test">foreign</a></svg>' +
      '<script>bad()</script><iframe src="https://example.test"></iframe><form action="https://example.test"><input name="x"></form>' +
      '<p style="position:fixed;background-image:url(https://example.test);color:red" onclick="bad()">Hello</p>' +
      '<img src="http://example.test/track" onerror="bad()"><a href="jav&#x61;script:bad()">Unsafe</a>' +
      '<a href="https://example.test/help" target="_self">Help</a>', document);
    expect(result.visible).toBe('<p style="color: red;">Hello</p><img referrerpolicy="no-referrer"><a>Unsafe</a>' +
      '<a href="https://example.test/help" target="_blank" rel="noopener noreferrer">Help</a>');
    expect(emailDocument(result.visible)).toContain(`content="${EMAIL_CSP}"`);
  });
});
