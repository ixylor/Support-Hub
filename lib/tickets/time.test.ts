import { describe, expect, it } from "vitest";
import { formatTicketRelativeTime, formatTicketTime } from "./time";

describe("ticket timestamps", () => {
  const at = new Date("2026-12-21T08:29:00Z");

  it("formats the same instant in the requested time zone", () => {
    expect(formatTicketTime(at, "UTC", "en-US")).toContain("8:29 AM");
    expect(formatTicketTime(at, "Asia/Kolkata", "en-US")).toContain("1:59 PM");
  });

  it("shows relative activity in minutes and days", () => {
    expect(formatTicketRelativeTime(at, at.getTime() + 5 * 60_000, "en-US")).toBe("5 min. ago");
    expect(formatTicketRelativeTime(at, at.getTime() + 24 * 60 * 60_000, "en-US")).toBe("yesterday");
  });
});
