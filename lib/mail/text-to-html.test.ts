import { describe, expect, it } from "vitest";
import { textToEmailHtml } from "./text-to-html";

const wrapper = '<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.5">';
const p = '<p style="margin:0 0 12px">';

describe("textToEmailHtml", () => {
  it("escapes input before generating any markup, including existing entity text", () => {
    expect(textToEmailHtml("<script>alert(\"a < b &amp; 'c'\")</script>"))
      .toBe(wrapper + p + "&lt;script&gt;alert(&quot;a &lt; b &amp;amp; &#39;c&#39;&quot;)&lt;/script&gt;</p></div>");
  });

  it("preserves paragraph spacing, sign-off line breaks and Windows line endings", () => {
    expect(textToEmailHtml("Hello,\r\n \t\r\nKind regards,\r\nThe Imeld Support Team"))
      .toBe(wrapper + p + "Hello,</p>" + p + "Kind regards,<br>The Imeld Support Team</p></div>");
  });

  it("turns successive list types into separate blocks within the same paragraph", () => {
    expect(textToEmailHtml("Steps:\n1. Log in\n2) Continue\n- Email us\n* Or call us\n• Keep the receipt\nDone."))
      .toBe(wrapper + p + "Steps:</p><ol><li>Log in</li><li>Continue</li></ol>" +
        "<ul><li>Email us</li><li>Or call us</li><li>Keep the receipt</li></ul>" + p + "Done.</p></div>");
  });

  it("links only bare HTTP and HTTPS URLs with escaped attributes and readable punctuation", () => {
    expect(textToEmailHtml('(https://example.com/help_(new)) and "http://example.com/?a=1&b=2". javascript:alert(1)'))
      .toBe(wrapper + p + '(<a href="https://example.com/help_(new)">https://example.com/help_(new)</a>) and &quot;' +
        '<a href="http://example.com/?a=1&amp;b=2">http://example.com/?a=1&amp;b=2</a>&quot;. javascript:alert(1)</p></div>');
  });

  it.each(["", "\r\n \t\r\n"])("wraps empty or blank text without adding a paragraph", (input) => {
    expect(textToEmailHtml(input)).toBe(wrapper + "</div>");
  });
});
