import { describe, expect, it } from "vitest";
import { defaultReplyRecipients, displayRecipients, MAX_REPLY_RECIPIENTS, validateReplyRecipients, type MessageRecipients } from "./recipients";

const address = (value: string) => ({ address: value });
const customer = address("customer@example.test");
const colleague = address("colleague@support.test");
const mailbox = address("desk@support.test");
const otherCustomer = address("other@example.test");
const ticket = { requesterEmail: customer.address, source: "email" as const, mailboxAddress: mailbox.address };

it("omits connected mailboxes from displayed inbound recipients only", () => {
  const recipients = { to: [address("DESK@support.test"), colleague], cc: [address("shared@support.test"), otherCustomer] };
  const own = new Set([mailbox.address, "shared@support.test"]);
  expect(displayRecipients(recipients, "inbound", own)).toEqual({ to: [colleague], cc: [otherCustomer] });
  expect(displayRecipients(recipients, "outbound", own)).toEqual(recipients);
});

function defaults(message: Partial<MessageRecipients>, own: string[] = []) {
  const recipients = { from: customer, replyTo: [], to: [mailbox], cc: [], ...message };
  return defaultReplyRecipients(ticket, [{ direction: "inbound", recipients }], own);
}

describe("default reply recipients", () => {
  it("keeps the customer in To when a colleague answered last and keeps the other recipients", () => {
    expect(defaults({ from: colleague, to: [mailbox, customer, otherCustomer] }))
      .toEqual({ to: [customer], cc: [colleague, otherCustomer] });
  });

  it("uses Reply-To for the sender", () => {
    const replyTo = address("replies@example.test");
    expect(defaults({ from: otherCustomer, replyTo: [replyTo] })).toEqual({ to: [customer, replyTo], cc: [] });
  });

  it("includes multiple external reply addresses in To", () => {
    const third = address("third@example.test");
    expect(defaults({ from: otherCustomer, replyTo: [otherCustomer, third] }).to).toEqual([customer, otherCustomer, third]);
  });

  it("keeps the customer when the only sender is a colleague", () => {
    expect(defaults({ from: colleague })).toEqual({ to: [customer], cc: [colleague] });
  });

  it("filters every mailbox address, duplicates, invalid addresses and no-reply senders", () => {
    expect(defaults({
      from: address("do-not-reply@example.test"),
      to: [address("DESK@SUPPORT.TEST"), address("shared@other.test"), address("bad"), otherCustomer],
      cc: [address("OTHER@example.test"), address("noreply@example.test"), address("customer@EXAMPLE.TEST")],
    }, ["SHARED@other.test"])).toEqual({ to: [customer], cc: [otherCustomer] });
  });

  it("uses To and Cc from the newest sent message while routing the inbound sender", () => {
    expect(defaultReplyRecipients(ticket, [
      { direction: "inbound", recipients: { from: otherCustomer, replyTo: [], to: [mailbox], cc: [] } },
      { direction: "outbound", recipients: { from: mailbox, replyTo: [], to: [customer], cc: [colleague] } },
    ], [])).toEqual({ to: [customer, otherCustomer], cc: [colleague] });
  });

  it("keeps everyone from the customer's thread when the last reply left the customer out", () => {
    const person = (address: string) => ({ address });
    expect(defaultReplyRecipients(
      { requesterEmail: "katherine@customer.test", source: "email", mailboxAddress: "help@imeld.test" },
      [
        { direction: "inbound", recipients: { from: person("mark@imeld.test"), replyTo: [], to: [person("katherine@customer.test")], cc: [person("help@imeld.test"), person("sam@customer.test")] } },
        { direction: "outbound", recipients: { from: person("help@imeld.test"), replyTo: [], to: [person("mark@imeld.test")], cc: [] } },
      ],
      [],
    )).toEqual({ to: [person("katherine@customer.test")], cc: [person("mark@imeld.test"), person("sam@customer.test")] });
  });

  it("keeps web replies addressed to the form submitter", () => {
    expect(defaultReplyRecipients({ ...ticket, source: "web" }, [], [])).toEqual({ to: [customer], cc: [] });
  });

  it("keeps To populated when the only customer address cannot receive replies", () => {
    expect(defaultReplyRecipients({ ...ticket, requesterEmail: "no-reply@example.test" }, [
      { direction: "inbound", recipients: { from: otherCustomer, replyTo: [], to: [mailbox], cc: [] } },
    ], [])).toEqual({ to: [otherCustomer], cc: [] });
  });
});

describe("recipient validation", () => {
  it("preserves the lists and display names", () => {
    const recipients = { to: [{ ...customer, name: "Customer" }], cc: [colleague] };
    expect(validateReplyRecipients(recipients)).toEqual(recipients);
  });

  it.each([
    null, { to: [], cc: [customer] }, { to: ["customer@example.test"], cc: [] },
    { to: [address("broken..address@example.test")], cc: [] },
    { to: [address("customer@example.test\r\n")], cc: [] },
    { to: [{ ...customer, name: "Customer\nCc:" }], cc: [] },
    { to: [customer], cc: [address("CUSTOMER@example.test")] },
    { to: [customer], cc: Array.from({ length: MAX_REPLY_RECIPIENTS }, (_, i) => address(i + "@example.test")) },
  ])("rejects invalid lists (%j)", (input) => {
    expect(validateReplyRecipients(input)).toBeNull();
  });
});
