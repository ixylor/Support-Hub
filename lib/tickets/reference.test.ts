import { expect, it } from "vitest";
import { filterInbox, type InboxRow } from "./inbox";
import { parseTicketNumber, ticketNumberPath, ticketReference } from "./reference";

it("formats the ticket number and its link", () => {
  expect(ticketReference(1042)).toBe("IMD-1042");
  expect(ticketNumberPath(1042)).toBe("/t/IMD-1042");
});

it.each(["1000", "IMD-2147483648", "test1042", "1042 more", "01042", "4e5"])("rejects %s", (value) => {
  expect(parseTicketNumber(value)).toBeNull();
});

it.each(["IMD-1042", "imd1042", "#1042", "1042"])("finds ticket %s in the inbox search", (query) => {
  const row = {
    number: 1042, id: "selected", status: "resolved", subject: "Login issue", requesterEmail: "customer@example.test",
    mailbox: { id: "mailbox", address: "help@example.test" }, mailboxProvider: "microsoft", source: "email",
    assigneeId: null, category: null, priority: null, senderName: null, preview: null, customerNotIncluded: false, lastMessageAt: new Date(), approvalKind: null,
  } satisfies InboxRow;
  expect(parseTicketNumber(query)).toBe(1042);
  expect(filterInbox([row, { ...row, number: 10420 }], { id: "admin", role: "admin" }, "inbox", {}, query)).toEqual([row]);
});
