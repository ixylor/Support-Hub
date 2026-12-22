import { describe, expect, it } from "vitest";
import { comparableMailText, htmlToText } from "./html-to-text";
import { textToEmailHtml } from "./text-to-html";

const wrapper = '<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.5">';
const p = '<p style="margin:0">';
const listStyle = ' style="margin-top:0;margin-bottom:0">';

describe("textToEmailHtml", () => {
  it("escapes input before generating any markup, including existing entity text", () => {
    expect(textToEmailHtml("<script>alert(\"a < b &amp; 'c'\")</script>"))
      .toBe(wrapper + p + "&lt;script&gt;alert(&quot;a &lt; b &amp;amp; &#39;c&#39;&quot;)&lt;/script&gt;</p></div>");
  });

  it("preserves paragraph spacing, sign-off line breaks and Windows line endings", () => {
    expect(textToEmailHtml("Hello,\r\n \t\r\n\r\nKind regards,\r\nThe Imeld Support Team"))
      .toBe(wrapper + p + "Hello,</p>" + p + "&nbsp;&nbsp;&nbsp;&nbsp;</p>" + p + "&nbsp;</p>" +
        p + "Kind regards,<br>The Imeld Support Team</p></div>");
  });

  it("turns successive list types into separate blocks within the same paragraph", () => {
    expect(textToEmailHtml("Steps:\n1. Log in\n2) Continue\n- Email us\n* Or call us\n• Keep the receipt\nDone."))
      .toBe(wrapper + p + "Steps:</p><ol" + listStyle + "<li>Log in</li><li>Continue</li></ol>" +
        "<ul" + listStyle + "<li>Email us</li><li>Or call us</li><li>Keep the receipt</li></ul>" + p + "Done.</p></div>");
  });

  it("uses real starting numbers, keeps jumps and nests items by indentation", () => {
    const html = textToEmailHtml("3. Open it\n\t- Check it\n  \t  8. Read details\n5. Save\n\nContinue:\n9. Confirm");
    expect(html).toContain('<ol start="3"' + listStyle + "<li>Open it<ul" + listStyle + "<li>Check it" +
      '<ol start="8"' + listStyle + '<li>Read details</li></ol></li></ul></li><li value="5">Save</li></ol>');
    expect(html).toContain('<ol start="9"' + listStyle + "<li>Confirm</li></ol>");
    expect(htmlToText(html)).toBe("3. Open it\n  - Check it\n    8. Read details\n5. Save\n\nContinue:\n9. Confirm");
  });

  it("keeps leading, internal and trailing spaces around links", () => {
    const input = "\t  Visit   https://example.com/help.  ";
    const html = textToEmailHtml(input);
    expect(html).toContain('&nbsp;'.repeat(6) + 'Visit&nbsp;&nbsp; <a href="https://example.com/help">https://example.com/help</a>.&nbsp;&nbsp;');
    expect(htmlToText(html)).toBe("      Visit   https://example.com/help.  ");
  });

  it.each([
    "Hello,\n\n\nTwo paragraphs.\n\nKind regards,\nSupport",
    "Steps:\n4. Open the menu\n\t* Find settings\n\t\t7) Choose alerts\n5) Save\n\nThen:\n9. Test",
    "  Hello,\n\tVisit   https://example.com/help?a=1&b=2.\n\n  Thanks,\n\tSupport",
  ])("compares the original and converted text for %j", (original) => {
    expect(comparableMailText(htmlToText(textToEmailHtml(original)))).toBe(comparableMailText(original));
  });

  it("ignores formatting changes while retaining a wording edit", () => {
    const stored = "Hello,\n\n4. Reset it\n  * See settings\n\nThanks!";
    expect(comparableMailText(htmlToText("<p>Hello,</p><ol><li>Reset it<ul><li>See settings</li></ul></li></ol><p>Thanks!</p>")))
      .toBe(comparableMailText(stored));
    expect(comparableMailText(htmlToText("<p>Hello,</p><ol><li>Replace it<ul><li>See settings</li></ul></li></ol><p>Thanks!</p>")))
      .not.toBe(comparableMailText(stored));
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
