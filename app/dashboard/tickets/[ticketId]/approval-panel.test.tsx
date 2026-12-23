import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { replyDocumentFromText } from "@/lib/mail/reply-document";
import type { RecipientDefaults } from "@/lib/mail/recipients";
import { ApprovalPanel } from "./approval-panel";
import { TicketActivityProvider } from "../live-ticket-refresh";
import { TicketWorkPanel } from "../processing";

const mobile = vi.hoisted(() => vi.fn(() => false));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/dashboard/tickets/ticket",
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: mobile }));

const original = "Hi Hannah, try checking the sound settings.";
const recipients = { to: [{ address: "hannah@example.test" }], cc: [] };
const revised = "  Hi Hannah, allow sound in your browser settings.\n\n\n\tThanks!  ";

beforeAll(async () => {
  await import("@/components/reply-editor-input");
});

afterEach(() => {
  mobile.mockReturnValue(false);
  vi.unstubAllGlobals();
});

function renderReply(saveAsDraft: boolean, decide?: Promise<Response>, defaults: RecipientDefaults = { recipients, unavailable: false }) {
  const fetchRequest = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  if (decide) fetchRequest.mockReturnValue(decide);
  const initial = { version: "a", processing: [], mailboxChecks: {} };
  vi.stubGlobal("fetch", vi.fn((url: string, options: RequestInit) =>
    url === "/api/tickets/activity" ? Promise.resolve(Response.json(initial))
      : url === "/api/tickets/ticket/reply" && !options?.method ? Promise.resolve(Response.json(defaults))
        : fetchRequest(url, options)));
  render(<TicketActivityProvider initial={initial}>
    <TicketWorkPanel ticketId="ticket" canRetry={false} />
    <ApprovalPanel ticketId="ticket" approvalId="approval" kind="send_email" confidence={0.94}
    proposal={{ body: original }} citations={[]} saveAsDraft={saveAsDraft} requester="hannah@example.test" requesterName="Hannah"
    mailbox={{ id: "mailbox", address: "support@example.test", authMode: "application", delegatedVia: null, sendMode: "send", status: "active" }} />
  </TicketActivityProvider>);
  return fetchRequest;
}

describe.each([
  { saveAsDraft: false, approve: "Approve and send", edit: "Send edited reply" },
  { saveAsDraft: true, approve: "Approve and save draft", edit: "Save edited draft" },
])("reply decisions (draft mode $saveAsDraft)", ({ saveAsDraft, approve, edit }) => {
  it("approves when the original text is restored", async () => {
    const fetchRequest = renderReply(saveAsDraft);
    const body = await screen.findByRole("textbox", { name: "Reply" });
    const { editor } = body as HTMLElement & { editor: Editor };
    act(() => { editor.commands.setContent(replyDocumentFromText(revised)); });
    expect(screen.getByTestId("approval-panel")).toHaveAttribute("data-pause-ticket-refresh");
    act(() => { editor.commands.setContent(replyDocumentFromText(original)); });
    expect(screen.getByTestId("approval-panel")).not.toHaveAttribute("data-pause-ticket-refresh");
    fireEvent.click(screen.getByRole("button", { name: approve }));
    expect(JSON.parse(fetchRequest.mock.calls[0][1].body)).toEqual({ decision: "approve", recipients });
    await waitFor(() => expect(screen.queryByTestId("approval-panel")).not.toBeInTheDocument());
  });

  it("submits the edited text with the edit decision", async () => {
    const fetchRequest = renderReply(saveAsDraft);
    const body = await screen.findByRole("textbox", { name: "Reply" });
    const { editor } = body as HTMLElement & { editor: Editor };
    act(() => { editor.commands.setContent(replyDocumentFromText(revised)); });
    fireEvent.click(screen.getByRole("button", { name: edit }));
    expect(JSON.parse(fetchRequest.mock.calls[0][1].body)).toEqual({
      decision: "edit", editedBody: revised, recipients, document: replyDocumentFromText(revised),
    });
    await waitFor(() => expect(screen.queryByTestId("approval-panel")).not.toBeInTheDocument());
  });

  it("treats a formatting-only change as an edit", async () => {
    const fetchRequest = renderReply(saveAsDraft);
    const body = await screen.findByRole("textbox", { name: "Reply" });
    const { editor } = body as HTMLElement & { editor: Editor };
    act(() => { editor.commands.selectAll(); });
    fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(screen.getByTestId("approval-panel")).toHaveAttribute("data-pause-ticket-refresh");
    fireEvent.click(screen.getByRole("button", { name: edit }));
    expect(JSON.parse(fetchRequest.mock.calls[0][1].body)).toMatchObject({
      decision: "edit", editedBody: original,
      document: { content: [{ content: [{ text: original, marks: [{ type: "bold" }] }] }] },
    });
    await waitFor(() => expect(screen.queryByTestId("approval-panel")).not.toBeInTheDocument());
  });
});

it("collapses and expands the edited reply without losing it", async () => {
  renderReply(false);
  const body = await screen.findByRole("textbox", { name: "Reply" });
  const { editor } = body as HTMLElement & { editor: Editor };
  act(() => { editor.commands.setContent(replyDocumentFromText(revised)); });
  const toggle = screen.getByRole("button", { name: "Minimize" });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: "Send edited reply" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Expand" }));
  expect(screen.getByRole("textbox", { name: "Reply" })).toHaveTextContent("allow sound in your browser settings.");
  expect(screen.getByRole("button", { name: "Send edited reply" })).toBeVisible();
});

it("shows the optimistic saving step and restores the edited reply after failure", async () => {
  let respond!: (response: Response) => void;
  renderReply(true, new Promise((resolve) => { respond = resolve; }));
  const body = await screen.findByRole("textbox", { name: "Reply" });
  const { editor } = body as HTMLElement & { editor: Editor };
  act(() => { editor.commands.setContent(replyDocumentFromText(revised)); });
  fireEvent.click(screen.getByRole("button", { name: "Save edited draft" }));
  expect(within(screen.getByRole("group", { name: "Background processing" })).getByRole("status")).toHaveTextContent("Saving the draft");
  await act(async () => { respond(Response.json({ error: "The review could not be saved." }, { status: 503 })); });
  expect(screen.queryByText("Working on this email")).not.toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("The review could not be saved.");
  expect(screen.getByRole("textbox", { name: "Reply" })).toBe(body);
  expect(body).toHaveTextContent("allow sound in your browser settings.");
  expect(screen.getByRole("button", { name: "Save edited draft" })).toBeEnabled();
});

it("closes the phone reply sheet after a successful decision", async () => {
  mobile.mockReturnValue(true);
  renderReply(false);
  fireEvent.click(screen.getByRole("button", { name: "Read the reply" }));
  expect(await screen.findByRole("dialog", { name: "Your reply" })).toBeVisible();
  const approve = screen.getByRole("button", { name: "Approve and send" });
  await waitFor(() => expect(approve).toBeEnabled());
  fireEvent.click(approve);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Your reply" })).not.toBeInTheDocument());
  expect(screen.getByRole("heading", { name: "Working on this email" })).toBeVisible();
});

it.each([false, true])("treats writing improvement as a proposed reply edit (phone %s)", async (phone) => {
  mobile.mockReturnValue(phone);
  const fetchRequest = renderReply(false, Promise.resolve(Response.json({
    document: replyDocumentFromText("Hi Hannah, check the sound settings."), changed: true,
  })));
  if (phone) fireEvent.click(screen.getByRole("button", { name: "Read the reply" }));
  const body = await screen.findByRole("textbox", { name: "Reply" });
  const focus = vi.spyOn(body, "focus").mockImplementation(() => {});
  try {
    fireEvent.click(screen.getByRole("button", { name: "Improve writing" }));
    expect(await screen.findByRole("button", { name: "Send edited reply" })).toBeEnabled();
    expect(fetchRequest).toHaveBeenCalledExactlyOnceWith("/api/tickets/ticket/reply", expect.objectContaining({
      body: expect.stringContaining('"action":"improve"'),
    }));
    const feedback = screen.getByText("Writing improved.").parentElement!;
    fireEvent.click(within(feedback).getByRole("button", { name: "Undo" }));
    expect(screen.getByRole("button", { name: "Approve and send" })).toBeEnabled();
  } finally {
    focus.mockRestore();
  }
});

it("shows the existing recipients, warns when the customer is removed, and still approves unchanged text", async () => {
  const fetchRequest = renderReply(false);
  const fields = screen.getByRole("group", { name: "Reply recipients" });
  const edit = within(fields).getByRole("button", { name: "Edit" });
  expect(within(fields).getByRole("button", { name: "Hannah (Customer)" })).toBeVisible();
  expect(within(fields).queryByRole("textbox")).not.toBeInTheDocument();
  await waitFor(() => expect(edit).toBeEnabled());
  fireEvent.click(edit);
  const remove = within(fields).getByRole("button", { name: "Remove hannah@example.test from To" });
  fireEvent.click(remove);
  const warning = screen.getByRole("alert");
  expect(warning).toHaveTextContent("Hannah won't receive this reply.");
  const done = within(fields).getByRole("button", { name: "Done" });
  expect(done).toBeDisabled();
  fireEvent.change(within(fields).getByRole("textbox", { name: "Add To address" }), { target: { value: "other@example.test" } });
  fireEvent.click(within(fields).getByRole("button", { name: "Add to To" }));
  fireEvent.click(done);
  expect(within(fields).queryByRole("textbox")).not.toBeInTheDocument();
  expect(warning).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Approve and send" }));
  expect(JSON.parse(fetchRequest.mock.calls[0][1].body)).toEqual({
    decision: "approve", recipients: { to: [{ address: "other@example.test" }], cc: [] },
  });
  await waitFor(() => expect(screen.queryByTestId("approval-panel")).not.toBeInTheDocument());
});

it.each([
  { recipients, unavailable: true },
  { recipients: { to: [{ address: "invalid" }], cc: [] }, unavailable: false },
  { recipients: { to: [], cc: [] }, unavailable: false },
])("opens the recipient fields when loaded defaults require attention ($recipients.to, unavailable $unavailable)", async (defaults) => {
  renderReply(false, undefined, defaults);
  expect(await screen.findByRole("textbox", { name: "Add To address" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
  if (defaults.unavailable) expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

it("shares one hint between the empty reply actions", async () => {
  renderReply(false);
  const body = await screen.findByRole("textbox", { name: "Reply" });
  const { editor } = body as HTMLElement & { editor: Editor };
  act(() => { editor.commands.clearContent(); });
  expect(screen.getByRole("button", { name: "Improve writing" })).toHaveAccessibleDescription("Type a reply first.");
  expect(screen.getByRole("button", { name: "Send edited reply" })).toHaveAccessibleDescription("Type a reply first.");
  expect(screen.getByText("Type a reply first.")).toBeVisible();
  expect(screen.queryByText("Type a reply to improve it.")).not.toBeInTheDocument();
});
