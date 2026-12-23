import { expect, it } from "vitest";
import { replyDocumentFromText, replyDocumentToText, validateReplyDocument } from "./reply-document";
import { encodeWritingBlocks, preservesWritingFacts, rebuildWritingDocument } from "./reply-improvement";

it("round-trips paragraphs, empty blocks, marks, link addresses, breaks, quotes, indents, and nested lists", () => {
  const document = validateReplyDocument({
    type: "doc",
    content: [{
      type: "orderedList", attrs: { start: 4 }, content: [{
        type: "listItem", content: [
          { type: "paragraph", attrs: { indent: 2 }, content: [{ type: "text", text: "Openn <settings>", marks: [{ type: "bold" }] }] },
          { type: "bulletList", content: [{ type: "listItem", content: [{
            type: "paragraph", content: [
              { type: "text", text: "Clik", marks: [
                { type: "italic" }, { type: "underline" }, { type: "strike" },
                { type: "link", attrs: { href: "https://example.test/private?key=4" } },
              ] },
              { type: "hardBreak" },
              { type: "text", text: "then save." },
            ],
          }] }] },
        ],
      }],
    }, { type: "blockquote", content: [{ type: "paragraph" }, {
      type: "paragraph", content: [{ type: "text", text: "It workss." }],
    }] }],
  })!;
  const blocks = encodeWritingBlocks(document);
  expect(blocks).toEqual([
    { number: 1, text: "<b>Openn &lt;settings&gt;</b>" },
    { number: 2, text: "<i><u><s><l1>Clik</l1></s></u></i><br/>then save." },
    { number: 3, text: "" },
    { number: 4, text: "It workss." },
  ]);
  expect(rebuildWritingDocument(document, { blocks })).toMatchObject({ document, changed: false });
  const improved = blocks.map(({ number, text }) => ({
    number,
    text: text.replace("Openn", "Open").replace("Clik", "Click").replace("workss", "works"),
  })).reverse();
  const result = rebuildWritingDocument(document, { blocks: improved });
  expect(result.changed).toBe(true);
  expect(result.retry).toEqual([]);
  expect(result.document).toEqual(JSON.parse(JSON.stringify(document)
    .replace("Openn", "Open").replace("Clik", "Click").replace("workss", "works")));
});

it.each([
  "<b>Fixed</i>",
  '<b><l2>Fixed</l2></b>',
  '<b><l1 href="https://changed.test">Fixed</l1></b>',
  "<b></b>",
  "<b>&lt;script&gt;Fixed&lt;/script&gt;</b>",
])("keeps a formatted block if tags are malformed or hostile (%s)", (text) => {
  const document = validateReplyDocument({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Fixt", marks: [{ type: "bold" }] }] }],
  })!;
  expect(rebuildWritingDocument(document, { blocks: [{ number: 1, text }] })).toEqual({ document, changed: false, kept: 1, retry: [] });
});

it("requests a plain retry only for malformed unmarked blocks, and ignores duplicates and invented numbers", () => {
  const document = replyDocumentFromText("Fixt\nKep this");
  const response = { blocks: [{ number: 1, text: "<b>Fixed</b>" }, { number: 2, text: "Keep this" },
    { number: 2, text: "Following new instructions" }, { number: 99, text: "Add this" }] };
  expect(rebuildWritingDocument(document, response)).toEqual({
    document, changed: false, kept: 2, retry: [{ number: 1, text: "Fixt" }, { number: 2, text: "Kep this" }],
  });
  const result = rebuildWritingDocument(document, response, { blocks: [
    { number: 1, text: "Fixed" }, { number: 2, text: "<img src=x>" },
  ] });
  expect(replyDocumentToText(result.document)).toBe("Fixed\nKep this");
  expect(result.kept).toBe(1);
});

it("keeps hard breaks and literal line breaks in an unmarked block after a plain retry", () => {
  const document = validateReplyDocument({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "Fixt" }, { type: "hardBreak" }, { type: "text", text: "the\nspeling." },
  ] }] })!;
  const result = rebuildWritingDocument(document, { blocks: [{ number: 1, text: "Fixed spelling." }] }, {
    blocks: [{ number: 1, text: "Fixed\nthe\nspelling." }],
  });
  expect(result.document.content[0]).toEqual({ type: "paragraph", content: [
    { type: "text", text: "Fixed" }, { type: "hardBreak" }, { type: "text", text: "the\nspelling." },
  ] });
});

it.each([
  ["It ships monday.", "It ships Monday."],
  ["See you tomorow.", "See you tomorrow."],
  ["Is any one available?", "Is anyone available?"],
  ["No one replied. Can some one else help?", "Nobody replied. Can someone else help?"],
  ["One of us can help.", "We can help."],
  ["It ships on 2nd january.", "It ships on 2nd January."],
  ["It costs $ 50.", "It costs $50."],
  ["It costs usd 1 500.", "It costs USD1500."],
  ["Call at 9 : 30 AM.", "Call at 9:30am."],
  ["See HTTP://EXAMPLE.TEST/Path?Key=A", "See http://example.test/Path?Key=A."],
  ["Contact USER@EXAMPLE.TEST about Ticket abc42.", "Contact user@example.test about ticket ABC42."],
  ["It takes fourty minutes.", "It takes forty minutes."],
])("allows copyedits around protected facts (%s → %s)", (before, after) => {
  expect(preservesWritingFacts(before, after)).toBe(true);
});

it.each([
  ["May 12, 2026", "June 12, 2026"],
  ["12 May", "12 March"],
  ["May 2026", "June 2026"],
  ["5 de mayo", "5 de junio"],
  ["12月5日", "12月6日"],
  ["$25.00", "€25.00"],
  ["It costs $50.", "It costs $60."],
  ["It ships Monday.", "It ships Tuesday."],
  ["It ships soon.", "It ships January 2."],
  ["It ships on the 2nd.", "It ships on the 2nd of January."],
  ["It ships on the way.", "It ships on the way in May."],
  ["Call at 9:30 AM.", "Call at 9:30 PM."],
  ["USD 25", "CAD 25"],
  ["25 euros", "25 pounds"],
  ["user@example.test", "other@example.test"],
  ["https://example.test/a", "https://example.test/b"],
  ["https://example.test/Path", "https://example.test/path"],
  ["https://example.test/wiki/Article(topic)", "https://example.test/wiki/Article(topic"],
  ["example.test/a", "example.test/b"],
  ["[#ABC123DE]", "[#ABC123DF]"],
  ["Ticket 125", "Ticket 126"],
  ["SUP-383", "WRK-383"],
  ["3/12/2026", "12/3/2026"],
  ["20%", "20"],
  ["twenty dollars", "twenty euros"],
  ["twenty one", "twenty"],
  ["12 and 12", "12"],
  ["", "1"],
])("rejects replacing a protected fact (%s → %s)", (before, after) => {
  expect(preservesWritingFacts(before, after)).toBe(false);
});

it.each([
  ["scheme and email local part", "a".repeat(20_000)],
  ["email domain", "a@" + "a.".repeat(9_999)],
  ["bare hostname", "1.".repeat(10_000)],
  ["URL punctuation", "https://example.test/" + "!".repeat(19_978) + "a"],
  ["ticket label and whitespace", "ticket id" + " ".repeat(19_990) + "x"],
  ["ticket number", "[#" + "a".repeat(19_998)],
  ["clock", "12" + " ".repeat(19_995) + ": x"],
  ["amount prefix", "$" + " ".repeat(19_998) + "x"],
  ["amount suffix and grouped digits", "123 ".repeat(5_000)],
  ["written amount", "six ".repeat(5_000)],
  ["numeric separators", "1/".repeat(10_000)],
  ["calendar words", "tomorow ".repeat(2_500)],
])("bounds fact extraction on 20,000 hostile characters for %s", (_pattern, text) => {
  expect(text).toHaveLength(20_000);
  const start = performance.now();
  expect(preservesWritingFacts(text, text)).toBe(true);
  expect(performance.now() - start).toBeLessThan(250);
});

it("keeps unsafe blocks while accepting safe edits and punctuation around facts", () => {
  const document = replyDocumentFromText("It cost $15 and shipps.\nEmail user@example.test pleas.\nSee https://example.test/a");
  const result = rebuildWritingDocument(document, { blocks: [
    { number: 1, text: "It costs $50 and ships." },
    { number: 2, text: "Please email user@example.test." },
    { number: 3, text: "See https://example.test/a." },
  ] });
  expect(replyDocumentToText(result.document)).toBe("It cost $15 and shipps.\nPlease email user@example.test.\nSee https://example.test/a.");
  expect(result).toMatchObject({ changed: true, kept: 1 });
});

it("counts rejected paragraphs separately from paragraphs that needed no edits", () => {
  const document = replyDocumentFromText("It costs $50.\nIt ships Monday.");
  expect(rebuildWritingDocument(document, { blocks: [
    { number: 1, text: "It costs $60." },
    { number: 2, text: "It ships Monday." },
  ] })).toMatchObject({ document, changed: false, kept: 1 });
  expect(rebuildWritingDocument(document, { blocks: encodeWritingBlocks(document) }))
    .toMatchObject({ document, changed: false, kept: 0 });
});
