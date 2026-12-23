import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

it("renders outbound HTML through the sanitizer and email frame", () => {
  render(<MessageList messages={[{ ...message, bodyHtml: '<p style="text-indent:2em" onclick="bad()">A reply</p><script>bad()</script>' }]} />);
  expect(screen.getByLabelText("Email from support@example.test").textContent).toBe('<p style="text-indent: 2em;">A reply</p>');
});

it.each(["inbound", "outbound"] as const)("preserves spaces, tabs and blank lines in plain %s messages", (direction) => {
  const { container } = render(<MessageList messages={[{ ...message, direction }]} />);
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
  render(<MessageList messages={[{ ...message, id: "inline-client-test",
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
