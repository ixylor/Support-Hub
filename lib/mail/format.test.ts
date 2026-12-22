import { expect, it } from "vitest";
import { normalizeEmailBody } from "./format";

it("joins generated soft wraps while keeping indentation on nested list items", () => {
  expect(normalizeEmailBody("Hello,\nthese are the steps.\n\n3. Start\n  - Find the right\n    setting\n\t4. Save\n\nThanks!"))
    .toBe("Hello, these are the steps.\n\n3. Start\n  - Find the right setting\n\t4. Save\n\nThanks!");
});

it("keeps list indentation even when the generated reply begins with a list", () => {
  expect(normalizeEmailBody("\n  3. Start\n\t- Check alerts\n\nThanks!\n")).toBe("  3. Start\n\t- Check alerts\n\nThanks!");
});
