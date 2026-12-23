import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { replyApprovalDecision } from "@/app/dashboard/tickets/[ticketId]/reply-approval-decision";
import { replyDocumentFromText, replyDocumentToText, validateReplyDocument } from "@/lib/mail/reply-document";
import ReplyEditorInput from "./reply-editor-input";

const labels = [
  "Bold", "Italic", "Underline", "Strikethrough", "Bulleted list", "Numbered list", "Indent",
  "Outdent", "Quote", "Link", "Clear formatting", "Undo", "Redo",
];

const rangeMethods = {
  getClientRects: () => [],
  getBoundingClientRect: () => new DOMRect(),
};
beforeAll(() => {
  for (const [name, value] of Object.entries(rangeMethods)) {
    Object.defineProperty(Range.prototype, name, { configurable: true, value });
  }
});
afterAll(() => {
  for (const name of Object.keys(rangeMethods)) Reflect.deleteProperty(Range.prototype, name);
});
afterEach(() => vi.unstubAllGlobals());

async function renderEditor(readOnly = false, text = "Reply text") {
  const onChange = vi.fn();
  const view = render(<ReplyEditorInput ticketId="ticket" label="Manual reply" placeholder="Reply to the customer"
    document={replyDocumentFromText(text)} readOnly={readOnly} onChange={onChange} />);
  const textbox = await screen.findByRole("textbox", { name: "Manual reply" });
  const toolbar = screen.getByRole("toolbar", { name: "Reply formatting" });
  const { editor } = textbox as HTMLElement & { editor: Editor };
  return { textbox, toolbar, editor, onChange, unmount: view.unmount };
}

it("still approves the original proposal after the editor normalizes its lists", async () => {
  const proposal = "3. Open settings\n  * Choose alerts\n5) Save\n6. Close the menu\n\nThanks!";
  const { editor, onChange, toolbar } = await renderEditor(false, proposal);
  expect(editor.getHTML()).toContain('<ol start="3"><li><p>Open settings</p><ul>');
  expect(within(toolbar).getByRole("button", { name: "Numbered list" })).toHaveAttribute("aria-pressed", "true");

  const loaded = editor.getJSON();
  act(() => { editor.commands.insertContent("Updated: "); });
  expect(replyApprovalDecision(proposal, onChange.mock.lastCall?.[0])).toBe("edit");
  act(() => { editor.commands.setContent(loaded); });
  const normalized = onChange.mock.lastCall?.[0];
  expect(validateReplyDocument(normalized)).toEqual(normalized);
  expect(replyApprovalDecision(proposal, normalized)).toBe("approve");
});

it("names every toolbar control and uses one tab stop with arrow navigation", async () => {
  const { toolbar, editor } = await renderEditor();
  const buttons = labels.map((name) => within(toolbar).getByRole("button", { name }));
  for (const button of buttons) expect(button).toHaveAttribute("aria-pressed", "false");
  expect(buttons.map((button) => button.tabIndex)).toEqual([0, ...Array(12).fill(-1)]);
  act(() => buttons[0].focus());
  fireEvent.keyDown(buttons[0], { key: "ArrowRight" });
  expect(buttons[1]).toHaveFocus();
  expect(buttons[1].tabIndex).toBe(0);
  fireEvent.keyDown(buttons[1], { key: "End" });
  expect(buttons[10]).toHaveFocus();
  fireEvent.keyDown(buttons[10], { key: "Home" });
  expect(buttons[0]).toHaveFocus();
  act(() => { editor.commands.setTextSelection({ from: 1, to: 6 }); });
  fireEvent.click(buttons[0]);
  expect(buttons[0]).toHaveAttribute("aria-pressed", "true");
  expect(buttons[0]).toHaveFocus();
});

it("indents paragraphs using the toolbar and uses Tab for indentation only in lists", async () => {
  const { editor, textbox, toolbar } = await renderEditor();
  fireEvent.click(within(toolbar).getByRole("button", { name: "Indent" }));
  expect(editor.state.doc.firstChild?.attrs.indent).toBe(1);
  expect(fireEvent.keyDown(textbox, { key: "Tab" })).toBe(true);
  expect(editor.state.doc.firstChild?.attrs.indent).toBe(1);
  fireEvent.click(within(toolbar).getByRole("button", { name: "Outdent" }));
  expect(editor.state.doc.firstChild?.attrs.indent).toBe(0);
  act(() => {
    editor.commands.setContent("<ul><li><p>First</p></li><li><p>Second</p></li></ul>");
    editor.commands.setTextSelection(12);
  });
  expect(fireEvent.keyDown(textbox, { key: "Tab" })).toBe(false);
  expect(editor.getHTML()).toContain("<p>First</p><ul>");
  expect(fireEvent.keyDown(textbox, { key: "Tab", shiftKey: true })).toBe(false);
  expect(editor.getHTML()).toBe("<ul><li><p>First</p></li><li><p>Second</p></li></ul>");
});

it("preserves supported paste formatting and whitespace and discards other formatting and unsafe links", async () => {
  const { editor, onChange } = await renderEditor();
  act(() => {
    editor.commands.selectAll();
    editor.view.pasteHTML('<p><strong>  Hello </strong><span style="color: red"> world  </span><img src=x>' +
      '<a href="javascript:alert(1)">unsafe</a> <a href="mailto:user@example.test">safe</a></p>', new Event("paste") as ClipboardEvent);
  });
  const result = onChange.mock.lastCall?.[0];
  expect(validateReplyDocument(result)).toEqual(result);
  expect(replyDocumentToText(result)).toBe("  Hello  world  unsafe safe");
  expect(editor.getHTML()).toContain("<strong>  Hello </strong>");
  expect(editor.getHTML()).toContain('<a href="mailto:user@example.test">safe</a>');
  expect(editor.getHTML()).not.toMatch(/<img|color:|javascript:/);
});

it("opens a named link popover and rejects links outside the permitted schemes", async () => {
  const { toolbar } = await renderEditor();
  fireEvent.click(within(toolbar).getByRole("button", { name: "Link" }));
  const address = await screen.findByRole("textbox", { name: "Link address" });
  fireEvent.change(address, { target: { value: "javascript:alert(1)" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(address).toHaveAttribute("aria-invalid", "true");
});

it("clears formatting and supports undo and redo", async () => {
  const { editor, toolbar } = await renderEditor();
  act(() => {
    editor.commands.setContent('<blockquote><p data-indent="2"><strong>Formatted</strong></p></blockquote>');
    editor.commands.selectAll();
  });
  fireEvent.click(within(toolbar).getByRole("button", { name: "Clear formatting" }));
  expect(editor.getHTML()).toBe("<p>Formatted</p>");
  fireEvent.click(within(toolbar).getByRole("button", { name: "Undo" }));
  expect(editor.getHTML()).toContain("<strong>Formatted</strong>");
  fireEvent.click(within(toolbar).getByRole("button", { name: "Redo" }));
  expect(editor.getHTML()).toBe("<p>Formatted</p>");
});

it("exposes a read-only field and disabled toolbar during a request", async () => {
  const { textbox, toolbar } = await renderEditor(true);
  expect(textbox).toHaveAttribute("aria-readonly", "true");
  expect(textbox).toHaveAttribute("contenteditable", "false");
  expect(within(toolbar).getAllByRole("button").every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
});

function improvedReply() {
  return {
    type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello", marks: [{ type: "bold" }] }] }],
  };
}

it("applies the improvement as one isolated undo step and shows a word comparison", async () => {
  const fetchReply = vi.fn().mockResolvedValue(Response.json({ document: improvedReply(), changed: true }));
  vi.stubGlobal("fetch", fetchReply);
  const { editor, textbox } = await renderEditor(false, "");
  act(() => { editor.commands.insertContent("<strong>Helo</strong>"); });
  fireEvent.click(screen.getByRole("button", { name: "Improve writing" }));
  await screen.findByText("Writing improved.");
  expect(editor.getHTML()).toBe("<p><strong>Hello</strong></p>");
  expect(JSON.parse(fetchReply.mock.calls[0][1].body)).toMatchObject({ action: "improve" });
  fireEvent.click(screen.getByRole("button", { name: "Show changes" }));
  expect(screen.getByText("Helo").closest("del")).toBeTruthy();
  expect(screen.getByText("Hello", { selector: "ins" })).toBeInTheDocument();
  fireEvent.keyDown(textbox, { key: "z", ctrlKey: true });
  expect(editor.getHTML()).toBe("<p><strong>Helo</strong></p>");
  expect(screen.queryByText("Writing improved.")).toBeNull();
  fireEvent.keyDown(textbox, { key: "z", ctrlKey: true });
  expect(editor.getHTML()).toBe("<p></p>");
});

it("cancels and ignores a late result, and aborts when the editor unmounts", async () => {
  let resolve!: (response: Response) => void;
  const fetchReply = vi.fn(() => new Promise<Response>((done) => { resolve = done; }));
  vi.stubGlobal("fetch", fetchReply);
  const { textbox, editor, onChange, unmount } = await renderEditor();
  fireEvent.click(screen.getByRole("button", { name: "Improve writing" }));
  const signal = (vi.mocked(fetch).mock.calls[0][1] as RequestInit).signal;
  expect(screen.getByRole("button", { name: "Improving…" })).toBeDisabled();
  expect(textbox).toHaveAttribute("contenteditable", "false");
  expect(textbox.closest("[data-pause-ticket-refresh]")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(signal?.aborted).toBe(true);
  expect(textbox).toHaveFocus();
  expect(textbox).toHaveAttribute("contenteditable", "true");
  await act(async () => { resolve(Response.json({ document: improvedReply(), changed: true })); });
  expect(editor.getText()).toBe("Reply text");
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Improve writing" }));
  const nextSignal = vi.mocked(fetch).mock.calls[1][1]?.signal;
  unmount();
  expect(nextSignal?.aborted).toBe(true);
});

it.each([[true, "Reply text", /current reply action/], [false, "  ", /Type a reply to improve it/]] as const)(
  "gives a reason for a disabled improvement",
  async (readOnly, contents, reason) => {
    await renderEditor(readOnly, contents);
    const button = screen.getByRole("button", { name: "Improve writing" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(reason);
  },
);

it("leaves the reply untouched on error and retries on request", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ error: "The writing agent is turned off." }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ document: replyDocumentFromText("Reply text"), changed: false })));
  const { editor, onChange } = await renderEditor();
  fireEvent.click(screen.getByRole("button", { name: "Improve writing" }));
  await screen.findByText("The writing agent is turned off.");
  expect(editor.getText()).toBe("Reply text");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Nothing to fix.");
  expect(onChange).not.toHaveBeenCalled();
});

it.each([
  [true, 1, "Writing improved. 1 paragraph was left as it was."],
  [true, 2, "Writing improved. 2 paragraphs were left as they were."],
  [false, 1, "Could not improve this safely. Your text is unchanged."],
])("shows the result when changed is %s and %s paragraphs were kept", async (changed, kept, message) => {
  const text = changed ? "Improved reply" : "Reply text";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    document: replyDocumentFromText(text), changed, kept,
  })));
  const { editor } = await renderEditor();
  fireEvent.click(screen.getByRole("button", { name: "Improve writing" }));
  await screen.findByText(message);
  expect(editor.getText()).toBe(text);
});

it("removes the improvement Undo after any new edit", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ document: improvedReply(), changed: true })));
  const { editor, toolbar } = await renderEditor();
  fireEvent.click(screen.getByRole("button", { name: "Improve writing" }));
  await screen.findByText("Writing improved.");
  act(() => {
    editor.commands.setTextSelection("Hello".length + 1);
    editor.commands.insertContent(" there");
  });
  await waitFor(() => expect(screen.queryByText("Writing improved.")).toBeNull());
  fireEvent.click(within(toolbar).getByRole("button", { name: "Undo" }));
  expect(editor.getText()).toBe("Hello");
});
