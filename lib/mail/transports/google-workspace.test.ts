import { afterEach, expect, it, vi } from "vitest";
import type { MailboxConnection } from "@/lib/mailbox/connection";
import { createGoogleWorkspaceTransport } from "./google-workspace";

vi.mock("@/lib/mailbox/access-token", () => ({ getAccessToken: vi.fn(async () => "test-token") }));
afterEach(() => vi.unstubAllGlobals());

it("creates a new Gmail conversation for a web request", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: "sent", threadId: "gmail-thread" }))
    .mockResolvedValueOnce(Response.json({ payload: { headers: [{ name: "Message-ID", value: "<sent@example.test>" }] } }));
  vi.stubGlobal("fetch", fetchMock);
  const mailbox: MailboxConnection = {
    id: "gmail", provider: "google", mailboxAddress: "support@example.test", authMode: "delegated",
    sendMode: "send", delegatedVia: null, encryptedRefreshToken: "unused", connectedByUserId: "admin",
    status: "active", syncCursor: null, sentSyncCursor: null, lastPolledAt: null, lastError: null,
    createdAt: new Date(), updatedAt: new Date(),
  };
  await expect(createGoogleWorkspaceTransport(mailbox).send({
    to: [{ address: "customer@example.test" }], cc: [{ address: "colleague@example.test" }], subject: "Re: Help [#1234ABCD]", bodyText: "Here is the fix.",
    initialWebReply: true, threadId: "web-thread", inReplyTo: null, references: [],
  })).resolves.toEqual({
    providerMessageId: "sent", providerThreadId: "gmail-thread", messageIdHeader: "<sent@example.test>", delivery: "sent",
  });
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty("threadId");
});

it.each([undefined, "<p><strong>Custom reply</strong></p>"])(
  "sends plain text and HTML alternatives while preserving threading (supplied HTML: %s)", async (bodyHtml) => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: "sent" }))
    .mockResolvedValueOnce(Response.json({ payload: { headers: [{ name: "Message-ID", value: "<sent@example.com>" }] } }));
  vi.stubGlobal("fetch", fetchMock);
  const mailbox: MailboxConnection = {
    id: "gmail", provider: "google", mailboxAddress: "support@example.com", authMode: "delegated",
    sendMode: "send", delegatedVia: null, encryptedRefreshToken: "unused", connectedByUserId: "admin",
    status: "active", syncCursor: null, sentSyncCursor: null, lastPolledAt: null, lastError: null,
    createdAt: new Date(), updatedAt: new Date(),
  };
  const bodyText = "1. Confirm a < b\n2) Continue";
  await expect(createGoogleWorkspaceTransport(mailbox).send({
    to: [{ address: "customer@example.com" }], cc: [{ address: "colleague@example.test" }], subject: "Re: Help", bodyText, bodyHtml, threadId: "thread",
    inReplyTo: "<latest@example.com>", references: ["<first@example.com>", "<latest@example.com>"],
  })).resolves.toEqual({ providerMessageId: "sent", messageIdHeader: "<sent@example.com>", delivery: "sent" });
  const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
  expect(payload.threadId).toBe("thread");
  const mime = Buffer.from(payload.raw, "base64url").toString("utf8");
  const boundary = mime.match(/multipart\/alternative; boundary="([^"]+)"/)?.[1];
  expect(boundary).toBeTruthy();
  const [headers, plain, html, closing] = mime.split("--" + boundary);
  expect(headers).toContain("To: customer@example.com\r\n");
  expect(headers).toContain("Cc: colleague@example.test\r\n");
  expect(headers).toContain("In-Reply-To: <latest@example.com>\r\n");
  expect(headers).toContain("References: <first@example.com> <latest@example.com>\r\n");
  expect(plain).toContain("Content-Type: text/plain; charset=UTF-8\r\n");
  expect(Buffer.from(plain.split("\r\n\r\n")[1], "base64").toString("utf8")).toBe(bodyText);
  expect(html).toContain("Content-Type: text/html; charset=UTF-8\r\n");
  const htmlBody = Buffer.from(html.split("\r\n\r\n")[1], "base64").toString("utf8");
  if (bodyHtml) expect(htmlBody).toBe(bodyHtml);
  else expect(htmlBody).toContain('<ol style="margin-top:0;margin-bottom:0"><li>Confirm a &lt; b</li><li>Continue</li></ol>');
  expect(closing).toBe("--\r\n");
});
