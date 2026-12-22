import { afterEach, describe, expect, it, vi } from "vitest";
import { getAccessToken } from "@/lib/mailbox/access-token";
import type { MailboxConnection } from "@/lib/mailbox/connection";
import { createMicrosoftGraphTransport } from "./microsoft-graph";

vi.mock("@/lib/mailbox/access-token", () => ({ getAccessToken: vi.fn(async () => "app-token") }));

const numberedReply = "Please check:\n1. Confirm a < b\n2. Restart.";
const formattedList = '<ol style="margin-top:0;margin-bottom:0"><li>Confirm a &lt; b</li><li>Restart.</li></ol>';
const customHtml = "<p><strong>Custom reply</strong></p>";

describe("Microsoft Graph transport", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["draft", undefined], ["send", undefined], ["draft", customHtml], ["send", customHtml],
  ] as const)("creates the first web reply in %s mode (supplied HTML: %s)", async (sendMode, bodyHtml) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "new/id", conversationId: "real-thread", internetMessageId: "<reply@example.test>" }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createMicrosoftGraphTransport({
      id: "web-mailbox", provider: "microsoft", authMode: "application", sendMode, delegatedVia: null,
      mailboxAddress: "support@example.test", encryptedRefreshToken: null, connectedByUserId: "admin",
      status: "active", syncCursor: null, sentSyncCursor: null, lastPolledAt: null, lastError: null,
      createdAt: new Date(), updatedAt: new Date(),
    });

    await expect(transport.send({
      to: "customer@example.test", subject: "Re: Help [#1234ABCD]", bodyText: numberedReply, bodyHtml,
      initialWebReply: true, threadId: "web-thread", replyToProviderMessageId: "web-message",
      inReplyTo: null, references: [],
    })).resolves.toEqual({
      providerMessageId: "new/id", providerThreadId: "real-thread",
      messageIdHeader: "<reply@example.test>", delivery: sendMode === "draft" ? "drafted" : "sent",
    });
    const base = "https://graph.microsoft.com/v1.0/users/support%40example.test/messages";
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(sendMode === "send" ? [base, base + "/new%2Fid/send"] : [base]);
    for (const [, request] of fetchMock.mock.calls) {
      expect(request.method).toBe("POST");
      expect(new Headers(request.headers).get("prefer")).toBe('IdType="ImmutableId"');
    }
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      subject: "Re: Help [#1234ABCD]",
      toRecipients: [{ emailAddress: { address: "customer@example.test" } }],
      body: { contentType: "HTML", content: bodyHtml ?? expect.stringContaining(formattedList) },
    });
  });

  it("verifies and replies from the bound mailbox", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "inbox" }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const mailbox: MailboxConnection = {
      id: "personal-connection", provider: "microsoft", authMode: "application",
      sendMode: "send", delegatedVia: null,
      mailboxAddress: "personal+alias@example.com", encryptedRefreshToken: null,
      connectedByUserId: "admin", status: "active", syncCursor: null, sentSyncCursor: null,
      lastPolledAt: null, lastError: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const transport = createMicrosoftGraphTransport(mailbox);
    await transport.verify();
    await expect(transport.send({
      to: "customer@example.com", subject: "Re: Help", bodyText: numberedReply,
      threadId: "thread", replyToProviderMessageId: "original/id", inReplyTo: null, references: [],
    })).resolves.toMatchObject({ providerMessageId: expect.stringMatching(/^graph-sent-/), delivery: "sent" });

    const base = "https://graph.microsoft.com/v1.0/users/personal%2Balias%40example.com";
    expect(fetchMock.mock.calls[0][0]).toBe(`${base}/mailFolders/inbox?$select=id`);
    expect(fetchMock.mock.calls[1][0]).toBe(`${base}/messages/original%2Fid/reply`);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "POST" });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).comment).toContain(formattedList);
    expect(getAccessToken).toHaveBeenCalledTimes(2);
    expect(getAccessToken).toHaveBeenCalledWith(mailbox);
  });

  it.each([undefined, customHtml])("creates a reply draft without calling send (supplied HTML: %s)", async (bodyHtml) => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: "draft-id" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createMicrosoftGraphTransport({
      id: "shared-connection", provider: "microsoft", authMode: "delegated",
      sendMode: "draft", delegatedVia: "agent@example.com",
      mailboxAddress: "shared@example.com", encryptedRefreshToken: "unused",
      connectedByUserId: "admin", status: "active", syncCursor: null, sentSyncCursor: null,
      lastPolledAt: null, lastError: null, createdAt: new Date(), updatedAt: new Date(),
    });

    await expect(transport.send({
      to: "customer@example.com", subject: "Re: Help", bodyText: numberedReply, bodyHtml,
      threadId: "thread", replyToProviderMessageId: "original/id", inReplyTo: null, references: [],
    })).resolves.toEqual({ providerMessageId: "draft-id", messageIdHeader: null, delivery: "drafted" });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "https://graph.microsoft.com/v1.0/users/shared%40example.com/messages/original%2Fid/createReply",
      expect.objectContaining({ method: "POST" }),
    );
    const request = fetchMock.mock.calls[0][1];
    expect(new Headers(request.headers).get("prefer")).toBe('IdType="ImmutableId"');
    if (bodyHtml) expect(JSON.parse(request.body).comment).toBe(bodyHtml);
    else expect(JSON.parse(request.body).comment).toContain(formattedList);
  });
});
