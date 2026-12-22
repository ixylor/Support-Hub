import { describe, expect, it } from "vitest";
import { htmlToText, normalizeMailText } from "./html-to-text";

describe("mail HTML to text", () => {
  it("keeps meaningful line breaks, removes hidden content, and decodes entities", () => {
    expect(htmlToText("<p>Hello&nbsp;&amp; welcome</p><div>See &lt;support@example.com&gt;</div><style>x</style><script>y</script>"))
      .toBe("Hello & welcome\nSee <support@example.com>");
  });

  it("decodes decimal and hexadecimal entities", () => {
    expect(htmlToText("&#65; &#x1F600; &quot;ok&quot; &apos;yes&apos;")).toBe('A 😀 "ok" \'yes\'');
  });

  it("strips surrounding blank lines and preserves the rest of the spacing", () => {
    expect(normalizeMailText("\r\n  \r\n\t a \r\n\r\n  \r\n b  \r\n\t")).toBe("\t a \n\n  \n b  ");
    expect(normalizeMailText(" \t\r\n\n")).toBe("");
  });

  it("converts indented HTML lists without inheriting source indentation", () => {
    const html = '<div>\n  First <strong>line</strong>\n  <ol start="4">\n    <li><p>One</p>\n' +
      '      <ul><li>Child</li></ul>\n    </li>\n    <li value="8">Two</li>\n  </ol>\n  <p>Last</p>\n</div>';
    expect(htmlToText(html)).toBe("First line\n4. One\n  - Child\n8. Two\nLast");
  });

  it("keeps explicit breaks and preformatted text", () => {
    expect(htmlToText("<p>One<br><br>Two</p>\n<pre>  Three\n\tFour</pre>")).toBe("One\n\nTwo\n  Three\n\tFour");
  });

  it("converts blank paragraph placeholders to empty lines and keeps meaningful nonbreaking spaces", () => {
    expect(htmlToText("<p>&nbsp;One</p>\n<p>&nbsp;</p>\n<p>&#160;</p>\n<p>Two&nbsp;&nbsp;</p>"))
      .toBe(" One\n\n\nTwo  ");
  });

  it.each([
    '<div id="divRplyFwdMsg">From: Support</div>',
    '<span id="appendonsend"></span>',
    '<blockquote>Original</blockquote>',
    '<div class="other gmail_quote">Original</div>',
  ])("can cut off quoted HTML at %s", (boundary) => {
    expect(htmlToText("<p>New reply</p>" + boundary + "<p>Earlier reply</p>", { stopAtQuotedHistory: true }))
      .toBe("New reply");
  });

  it.each([
    ["repeated open tags", "<a ".repeat(120_000)],
    ["unclosed quoted attributes", '<a title="\''.repeat(40_000)],
    ["an oversized attribute list", "<div " + "other = '>' ".repeat(30_000) + "id='appendonsend'>History</div>"],
  ])("extracts text in under half a second with %s", (pattern, hostile) => {
    const start = performance.now();
    const text = htmlToText("<p>Reply</p>" + hostile, { stopAtQuotedHistory: true });
    expect(performance.now() - start).toBeLessThan(500);
    if (pattern === "an oversized attribute list") expect(text).toBe("Reply");
    else expect(text).toMatch(/^Reply\n<a /);
  });
});
