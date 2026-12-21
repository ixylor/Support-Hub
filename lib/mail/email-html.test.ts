import { describe, expect, it } from "vitest";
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
