import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { expect, it, vi } from "vitest";
import { replyApprovalDecision } from "@/app/dashboard/tickets/[ticketId]/reply-approval-decision";
import { replyDocumentFromText, replyDocumentToText, validateReplyDocument } from "@/lib/mail/reply-document";
import ReplyEditorInput from "./reply-editor-input";

const labels = [
  "Bold", "Italic", "Underline", "Strikethrough", "Bulleted list", "Numbered list", "Indent",
  "Outdent", "Quote", "Link", "Clear formatting", "Undo", "Redo",
];

async function renderEditor(readOnly = false, text = "Reply text") {
  const onChange = vi.fn();
  render(<ReplyEditorInput label="Manual reply" placeholder="Reply to the customer"
    document={replyDocumentFromText(text)} readOnly={readOnly} onChange={onChange} />);
  const textbox = await screen.findByRole("textbox", { name: "Manual reply" });
  const toolbar = screen.getByRole("toolbar", { name: "Reply formatting" });
  const { editor } = textbox as HTMLElement & { editor: Editor };
  return { textbox, toolbar, editor, onChange };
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
