import { afterEach, expect, it, vi } from "vitest";
import type { MailboxConnection } from "@/lib/mailbox/connection";
import { ReplyPreparationError } from "../transport";
import { createMicrosoftGraphTransport } from "./microsoft-graph";

vi.mock("@/lib/mailbox/access-token", () => ({ getAccessToken: vi.fn(async () => "test-token") }));

afterEach(() => vi.unstubAllGlobals());

const mailbox: MailboxConnection = {
  id: "mailbox", provider: "microsoft", authMode: "application", sendMode: "send", delegatedVia: null,
  mailboxAddress: "support@example.test", encryptedRefreshToken: null, connectedByUserId: "admin",
  status: "active", syncCursor: null, sentSyncCursor: null, lastPolledAt: null, lastError: null,
  createdAt: new Date(), updatedAt: new Date(),
};
const message = {
  to: [{ address: "customer@example.test", name: "Customer" }],
  cc: [{ address: "colleague@example.test" }],
  subject: "Re: Help", bodyText: "Here is the fix.", bodyHtml: "<p>Here is the fix.</p>",
  threadId: "thread", inReplyTo: null, references: [],
};
const receipt = { id: "draft/id", conversationId: "thread", internetMessageId: "<reply@example.test>" };

function mockReply(draft = receipt) {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ value: [
      { id: "old/id", sentDateTime: "2026-01-01T01:00:00Z" },
      { id: "latest/id", sentDateTime: "2026-01-01T02:00:00Z" },
    ] }))
    .mockResolvedValueOnce(Response.json(draft, { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

it.each(["draft", "send"] as const)("sets the exact recipients in %s mode", async (sendMode) => {
  const fetchMock = mockReply()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 202 }));
  const beforeSend = vi.fn(async () => { expect(fetchMock).toHaveBeenCalledTimes(3); });
  await expect(createMicrosoftGraphTransport({ ...mailbox, sendMode }).send({
    ...message, onReadyToSend: beforeSend,
  })).resolves.toEqual({
    providerMessageId: "draft/id", delivery: sendMode === "send" ? "sent" : "drafted", messageIdHeader: receipt.internetMessageId,
  });
  expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get("$filter")).toContain("conversationId eq 'thread'");
  expect(fetchMock.mock.calls[1][0]).toMatch(/latest%2Fid\/createReplyAll$/);
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ comment: message.bodyHtml });
  expect(fetchMock.mock.calls[2][1].method).toBe("PATCH");
  expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({
    toRecipients: [{ emailAddress: message.to[0] }], ccRecipients: [{ emailAddress: message.cc[0] }],
    bccRecipients: [],
  });
  if (sendMode === "send") {
    expect(beforeSend).toHaveBeenCalledWith(expect.objectContaining({ providerMessageId: "draft/id" }));
    expect(fetchMock.mock.calls[3][0]).toMatch(/draft%2Fid\/send$/);
  } else {
    expect(beforeSend).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  }
  for (const [, init] of fetchMock.mock.calls) expect(new Headers(init.headers).get("prefer")).toBe('IdType="ImmutableId"');
});

it.each(["wrong conversation", "patch failure"])("cleans up after %s", async (failure) => {
  const fetchMock = mockReply(failure === "wrong conversation" ? { ...receipt, conversationId: "wrong" } : receipt);
  if (failure === "patch failure") fetchMock.mockResolvedValueOnce(new Response(null, { status: 400 }));
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(createMicrosoftGraphTransport(mailbox).send(message)).rejects.toThrow(ReplyPreparationError);
  expect(fetchMock.mock.calls.at(-1)).toEqual([
    expect.stringMatching(/draft%2Fid$/), expect.objectContaining({ method: "DELETE" }),
  ]);
  expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/send"))).toBe(false);
});

it("keeps the persisted draft id when send is uncertain", async () => {
  const fetchMock = mockReply().mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockRejectedValueOnce(new Error("Connection closed"));
  const onReadyToSend = vi.fn();
  await expect(createMicrosoftGraphTransport(mailbox).send({ ...message, onReadyToSend })).rejects.toThrow("Connection closed");
  expect(onReadyToSend).toHaveBeenCalledWith(expect.objectContaining({ providerMessageId: "draft/id" }));
  expect(fetchMock.mock.calls.at(-1)?.[0]).toMatch(/draft%2Fid\/send$/);
});

it.each(["draft", "send"] as const)("creates the first web reply in %s mode", async (sendMode) => {
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(new Response(null, { status: 202 }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(createMicrosoftGraphTransport({ ...mailbox, sendMode }).send({
    ...message, initialWebReply: true, subject: "Re: Help [IMD-1042]",
  })).resolves.toMatchObject({ providerMessageId: "draft/id", providerThreadId: "thread" });
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    subject: "Re: Help [IMD-1042]", body: { contentType: "HTML", content: message.bodyHtml },
    toRecipients: [{ emailAddress: message.to[0] }], ccRecipients: [{ emailAddress: message.cc[0] }],
  });
});

it("uses the next newest message when the newest one was removed", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ value: [
      { id: "previous", sentDateTime: "2026-01-01T01:00:00Z" },
      { id: "removed", sentDateTime: "2026-01-01T02:00:00Z" },
    ] }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(createMicrosoftGraphTransport({ ...mailbox, sendMode: "draft" }).send(message))
    .resolves.toMatchObject({ delivery: "drafted" });
  expect(fetchMock.mock.calls[1][0]).toMatch(/removed\/createReplyAll$/);
  expect(fetchMock.mock.calls[2][0]).toMatch(/previous\/createReplyAll$/);
});

it("reports an unconfirmed draft creation without calling send", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ value: [{ id: "latest" }] }))
    .mockRejectedValueOnce(new Error("Connection closed"));
  vi.stubGlobal("fetch", fetchMock);
  await expect(createMicrosoftGraphTransport(mailbox).send(message)).rejects.toThrow("may have created a draft");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
