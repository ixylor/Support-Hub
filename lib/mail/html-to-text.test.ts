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

  it("normalizes CRLF and excessive blank lines without squashing paragraphs", () => {
    expect(normalizeMailText("a\r\n\r\n\r\n b  \r\n")).toBe("a\n\n b");
  });
});
