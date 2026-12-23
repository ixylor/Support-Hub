import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MessageList, type MessageListItem } from "./message-list";

vi.mock("./email-frame", () => ({
  EmailFrame: ({ markup, title }: { markup: string; title: string }) => <pre aria-label={title}>{markup}</pre>,
}));

afterEach(() => vi.unstubAllGlobals());

const message: MessageListItem = {
  id: "message", direction: "outbound", senderName: "Support", senderEmail: "support@example.test",
  body: "  Lines\n\n\n\tIndented  ", bodyHtml: null, draftBody: null,
  delivery: "sent", sentVia: "outlook", sentAt: new Date("2026-12-01T10:00:00Z"),
  attachments: [], isWebSubmission: false,
};
const ticket = {
  ticketId: "ticket", customer: "alice@example.org", mailboxAddress: "support@example.test",
};

it("renders outbound HTML through the sanitizer and email frame", () => {
  render(<MessageList {...ticket} messages={[{ ...message, bodyHtml: '<p style="text-indent:2em" onclick="bad()">A reply</p><script>bad()</script>' }]} />);
  expect(screen.getByLabelText("Email from support@example.test").textContent).toBe('<p style="text-indent: 2em;">A reply</p>');
});

it.each(["inbound", "outbound"] as const)("preserves spaces, tabs and blank lines in plain %s messages", (direction) => {
  const { container } = render(<MessageList {...ticket} messages={[{ ...message, direction }]} />);
  expect(container.querySelector(".whitespace-pre-wrap")?.textContent).toBe(message.body);
});

it("fetches CID pictures only in open sections, aborts on close, and reuses successful pictures", async () => {
  const calls: { cid: string; signal: AbortSignal }[] = [];
  const request = vi.fn((url: string, init: RequestInit) => {
    const { searchParams } = new URL(url, "http://localhost");
    const cid = searchParams.get("cid")!;
    calls.push({ cid, signal: init.signal! });
    if (cid === "quoted") return new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    });
    return Promise.resolve({ ok: true, headers: new Headers({
      "Content-Type": "image/png", "X-Picture-Attachment-Ids": "first",
    }), blob: async () => new Blob(["test bytes"], { type: "image/png" }) } as Response);
  });
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("Image", class { decode = async () => {}; });
  render(<MessageList {...ticket} messages={[{ ...message, id: "inline-client-test",
    bodyHtml: '<img src="cid:one"><blockquote><img src="cid:quoted"></blockquote>',
    attachments: [{ id: "first", filename: "image.png", contentType: "image/png", sizeBytes: 10 }],
  }]} />);
  const mainFrame = () => screen.getByLabelText("Email from support@example.test");
  await waitFor(() => expect(mainFrame().textContent).toContain("data:image/png;base64,"));
  expect(screen.queryByText(/image\.png/)).toBeNull();
  expect(calls.map(({ cid }) => cid)).toEqual(["one"]);
  fireEvent.click(screen.getByText("Show quoted text"));
  await waitFor(() => expect(calls.map(({ cid }) => cid)).toEqual(["one", "quoted"]));
  const toggle = screen.getByRole("button", { name: /Support.*support@example\.test/ });
  fireEvent.click(toggle);
  expect(calls[1].signal.aborted).toBe(true);
  fireEvent.click(toggle);
  await waitFor(() => expect(mainFrame().textContent).toContain("data:image/png;base64,"));
  expect(calls.map(({ cid }) => cid)).toEqual(["one", "quoted"]);
});

const recipientDetails = {
  from: { address: "support@example.test" }, replyTo: [],
  to: [{ address: "ALICE@example.org", name: "Alice" }, { address: "support@example.test" }],
  cc: [{ address: "team@EXAMPLE.TEST", name: "Team" }, { address: "shared@example.test" }, { address: "friend@example.org" }],
};

it("classifies To and Cc on a collapsed message", () => {
  const recipients = { to: recipientDetails.to.slice(0, 1), cc: [recipientDetails.cc[0], recipientDetails.cc[2]] };
  render(<MessageList {...ticket} messages={[
    { ...message, direction: "inbound", recipients }, { ...message, id: "latest" },
  ]} />);
  const article = within(screen.getAllByRole("article")[0]);
  const group = within(article.getByRole("group", { name: "Message recipients" }));
  expect(article.getByRole("button", { name: /Support.*support@example\.test/ })).toHaveAttribute("aria-expanded", "false");
  expect(group.getByText("To")).toBeVisible();
  expect(group.getByText("Cc")).toBeVisible();
  expect(group.getByRole("button", { name: "Alice (Customer)" })).toHaveAttribute("data-variant", "customer");
  expect(group.getByRole("button", { name: "Team (Colleague)" })).toHaveAttribute("data-variant", "colleague");
  expect(group.getByRole("button", { name: "friend@example.org (External)" })).toHaveAttribute("data-variant", "external");
});

it("reveals the full address on keyboard focus and dismisses it with Escape", async () => {
  render(<MessageList {...ticket} messages={[{ ...message, recipients: recipientDetails }]} />);
  const alice = screen.getByRole("button", { name: "Alice (Customer)" });
  act(() => alice.focus());
  expect(alice).toHaveFocus();
  const popup = await screen.findByRole("tooltip");
  expect(within(popup).getByText("ALICE@example.org")).toBeVisible();
  fireEvent.keyDown(alice, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  expect(alice).toHaveFocus();
});

it("reveals the full address when the recipient is pressed", async () => {
  render(<MessageList {...ticket} messages={[{ ...message, recipients: recipientDetails }]} />);
  fireEvent.click(screen.getByRole("button", { name: "Alice (Customer)" }));
  expect(await screen.findByRole("tooltip")).toHaveTextContent("ALICE@example.org");
});

it("shows three of five recipients and expands the rest independently of the message", () => {
  render(<MessageList {...ticket} messages={[{ ...message, recipients: recipientDetails }, { ...message, id: "latest" }]} />);
  const article = within(screen.getAllByRole("article")[0]);
  const more = article.getByRole("button", { name: "Show 2 more recipients" });
  expect(more).toHaveTextContent("+2");
  expect(article.getByRole("group", { name: "Message recipients" })).toBeVisible();
  expect(article.queryByRole("button", { name: "friend@example.org (External)" })).toBeNull();
  expect(more.parentElement?.closest("button")).toBeNull();
  fireEvent.click(more);
  expect(more).toHaveAttribute("aria-expanded", "true");
  expect(article.getByRole("button", { name: "friend@example.org (External)" })).toBeVisible();
  expect(article.getByRole("button", { name: /Support.*support@example\.test/ })).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(more);
  expect(article.queryByRole("button", { name: "friend@example.org (External)" })).toBeNull();
});

it("shows all four people without an overflow button", () => {
  render(<MessageList {...ticket} messages={[{
    ...message, recipients: { ...recipientDetails, cc: recipientDetails.cc.slice(0, 2) },
  }]} />);
  const group = within(screen.getByRole("group", { name: "Message recipients" }));
  expect(group.getAllByRole("button")).toHaveLength(4);
  expect(group.queryByRole("button", { name: /more recipients/ })).toBeNull();
});

it.each(["sent", "drafted", "discarded"] as const)("shows the customer warning only on sent or drafted replies (%s)", (delivery) => {
  const { rerender } = render(<MessageList {...ticket} messages={[{
    ...message, delivery, recipients: { ...recipientDetails, to: [] },
  }]} />);
  const warning = screen.queryByText("Customer not included");
  if (delivery === "discarded") expect(warning).toBeNull();
  else expect(warning).toHaveAttribute("data-variant", "warning");
  rerender(<MessageList {...ticket} messages={[{
    ...message, delivery, recipients: { ...recipientDetails, to: [], cc: recipientDetails.to },
  }]} />);
  expect(screen.queryByText("Customer not included")).toBeNull();
});

it.each([true, false])("backfills once across automatic refreshes (mailbox available: %s)", async (available) => {
  const fetchRecipients = vi.fn(async () => available
    ? Response.json({ [message.id]: recipientDetails })
    : new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetchRecipients);
  const { rerender } = render(<MessageList {...ticket} canBackfill messages={[message]} />);
  expect(screen.queryByRole("group", { name: "Message recipients" })).toBeNull();
  await act(async () => { await fetchRecipients.mock.results[0].value; });
  rerender(<MessageList {...ticket} canBackfill messages={[{ ...message }]} />);
  expect(fetchRecipients).toHaveBeenCalledExactlyOnceWith("/api/tickets/ticket/recipients", { method: "POST" });
  const group = screen.queryByRole("group", { name: "Message recipients" });
  if (available) expect(group).toBeVisible();
  else expect(group).toBeNull();
});
