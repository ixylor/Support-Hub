import { describe, expect, it } from "vitest";
import { MAILBOX_BADGE_COLORS, mailboxBadgeColor } from "./badge";

describe("mailbox badge colours", () => {
  it("maps the same connection id to the same palette colour", () => {
    expect(mailboxBadgeColor("connection-a")).toBe(mailboxBadgeColor("connection-a"));
    expect(MAILBOX_BADGE_COLORS).toContain(mailboxBadgeColor("connection-a"));
  });

  it("uses more than one colour across mailbox ids", () => {
    expect(new Set(["a", "b", "c", "d"].map(mailboxBadgeColor)).size).toBeGreaterThan(1);
  });
});
