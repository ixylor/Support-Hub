import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MessageList, type MessageListItem } from "./message-list";

vi.mock("./email-frame", () => ({
  EmailFrame: ({ markup, title }: { markup: string; title: string }) => <pre aria-label={title}>{markup}</pre>,
}));

const message: MessageListItem = {
  id: "message", direction: "outbound", senderName: "Support", senderEmail: "support@example.test",
  body: "  Lines\n\n\n\tIndented  ", bodyHtml: null, draftBody: null,
  delivery: "sent", sentVia: "outlook", sentAt: new Date("2026-12-01T10:00:00Z"),
  attachments: [], isWebSubmission: false,
};

it("renders outbound HTML through the sanitizer and email frame", () => {
  render(<MessageList messages={[{ ...message, bodyHtml: '<p style="text-indent:2em" onclick="bad()">A reply</p><script>bad()</script>' }]} />);
  expect(screen.getByLabelText("Email from support@example.test").textContent).toBe('<p style="text-indent: 2em;">A reply</p>');
});

it.each(["inbound", "outbound"] as const)("preserves spaces, tabs and blank lines in plain %s messages", (direction) => {
  const { container } = render(<MessageList messages={[{ ...message, direction }]} />);
  expect(container.querySelector(".whitespace-pre-wrap")?.textContent).toBe(message.body);
});
