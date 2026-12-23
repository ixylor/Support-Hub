import { expect, it } from "vitest";
import { compareWriting } from "./writing-comparison";

it("compares by words and preserves whitespace, punctuation, and both versions", () => {
  const before = "Please resset\nthis now.";
  const after = "Please reset\nthis now!";
  const changes = compareWriting(before, after);
  expect(changes).toEqual([
    { kind: "same", text: "Please " },
    { kind: "removed", text: "resset" },
    { kind: "added", text: "reset" },
    { kind: "same", text: "\nthis now" },
    { kind: "removed", text: "." },
    { kind: "added", text: "!" },
  ]);
});

it("groups large differences and retains both versions", () => {
  const before = "Please " + "old ".repeat(500) + "today.";
  const after = "Please " + "new ".repeat(500) + "today.";
  const changes = compareWriting(before, after);
  expect(changes.map(({ kind }) => kind)).toEqual(["same", "removed", "added", "same"]);
  expect(changes.filter(({ kind }) => kind !== "added").map(({ text }) => text).join("")).toBe(before);
  expect(changes.filter(({ kind }) => kind !== "removed").map(({ text }) => text).join("")).toBe(after);
});
