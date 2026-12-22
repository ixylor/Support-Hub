import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { replyDocumentFromText } from "@/lib/mail/reply-document";
import { ApprovalPanel } from "./approval-panel";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

const original = "Hi Hannah, try checking the sound settings.";
const revised = "  Hi Hannah, allow sound in your browser settings.\n\n\n\tThanks!  ";

beforeAll(async () => {
  await import("@/components/reply-editor-input");
});

afterEach(() => vi.unstubAllGlobals());

function renderReply(saveAsDraft: boolean) {
  const fetchRequest = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchRequest);
  render(<ApprovalPanel ticketId="ticket" approvalId="approval" kind="send_email" confidence={0.94}
    proposal={{ body: original }} citations={[]} saveAsDraft={saveAsDraft} requester="hannah@example.test"
    mailbox={{ id: "mailbox", address: "support@example.test", authMode: "application", delegatedVia: null, sendMode: "send", status: "active" }} />);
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
    expect(JSON.parse(fetchRequest.mock.calls[0][1].body)).toEqual({ decision: "approve" });
    await waitFor(() => expect(screen.getByText("Review recorded")).toBeVisible());
  });

  it("submits the edited text with the edit decision", async () => {
    const fetchRequest = renderReply(saveAsDraft);
    const body = await screen.findByRole("textbox", { name: "Reply" });
    const { editor } = body as HTMLElement & { editor: Editor };
    act(() => { editor.commands.setContent(replyDocumentFromText(revised)); });
    fireEvent.click(screen.getByRole("button", { name: edit }));
    expect(JSON.parse(fetchRequest.mock.calls[0][1].body)).toEqual({
      decision: "edit", editedBody: revised, document: replyDocumentFromText(revised),
    });
    await waitFor(() => expect(screen.getByText("Review recorded")).toBeVisible());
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
    await waitFor(() => expect(screen.getByText("Review recorded")).toBeVisible());
  });
});
