import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MailboxConnection } from "@/lib/mailbox/connection";
import { MailboxRequestError } from "@/lib/mailbox/errors";
import type { ProviderMessage } from "./provider";
import { pollAllMailboxes, pollMailboxOnce } from "./poll-mailbox";

const mocks = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
  listMailboxConnections: vi.fn(),
  recordPollResult: vi.fn(),
  updateSyncCursor: vi.fn(),
  getNewMessages: vi.fn(),
  ingestMessage: vi.fn(),
  syncOutlookSent: vi.fn(),
}));
vi.mock("@/lib/mailbox/access-token", () => ({ getAccessToken: mocks.getAccessToken }));
vi.mock("@/lib/mailbox/connection", () => mocks);
vi.mock("@/lib/ingestion/providers", () => ({ getMailProvider: () => ({ getNewMessages: mocks.getNewMessages }) }));
vi.mock("./ingest-message", () => ({ ingestMessage: mocks.ingestMessage }));
vi.mock("./sync-outlook-sent", () => ({ syncOutlookSent: mocks.syncOutlookSent }));

function mailbox(id: string): MailboxConnection {
  return {
    id, provider: "microsoft", authMode: "application", mailboxAddress: `${id}@example.com`,
    sendMode: "send", delegatedVia: null,
    encryptedRefreshToken: null, connectedByUserId: "admin", status: "active", syncCursor: "previous",
    sentSyncCursor: null, lastPolledAt: null, lastError: null, createdAt: new Date(), updatedAt: new Date(),
  };
}

function message(id: string): ProviderMessage {
  return {
    providerMessageId: id, providerThreadId: id, senderEmail: "customer@example.com",
    subject: "Help", bodyText: "Body", sentAt: new Date("2026-09-19T10:00:00Z"),
    syncCursor: `cursor-${id}`, attachments: [],
  };
}

describe("mailbox polling", () => {
  const support = mailbox("support");

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getAccessToken.mockResolvedValue("app-token");
    mocks.getNewMessages.mockResolvedValue({ messages: ["one", "two", "three"].map(message), nextCursor: "cursor-three" });
    mocks.ingestMessage.mockResolvedValue(true);
  });

  it("does nothing when no mailbox is active", async () => {
    mocks.listMailboxConnections.mockResolvedValue([]);
    expect(await pollAllMailboxes()).toEqual([]);
    expect(mocks.getAccessToken).not.toHaveBeenCalled();
  });

  it("uses the connection address and advances its cursor after successful ingestion", async () => {
    expect(await pollMailboxOnce(support)).toMatchObject({ ingested: 3, error: null });
    expect(mocks.getNewMessages).toHaveBeenCalledWith("app-token", "previous", support.mailboxAddress, undefined);
    expect(mocks.updateSyncCursor).toHaveBeenCalledWith(support.id, "cursor-three");
    expect(mocks.recordPollResult).toHaveBeenCalledWith(support.id, { error: null });
  });

  it.each([
    ["one", undefined],
    ["two", "cursor-one"],
  ])("only advances through consecutive successes when %s fails", async (failingId, expectedCursor) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.ingestMessage.mockImplementation(async (_id, item: ProviderMessage) => {
      if (item.providerMessageId === failingId) throw new Error("Could not ingest");
      return true;
    });
    expect(await pollMailboxOnce(support)).toMatchObject({ ingested: 2, error: expect.stringContaining(failingId) });
    if (expectedCursor) {
      expect(mocks.updateSyncCursor).toHaveBeenCalledWith(support.id, expectedCursor);
    } else {
      expect(mocks.updateSyncCursor).not.toHaveBeenCalled();
    }
    log.mockRestore();
  });

  it("advances past a deduplicated message without counting it as newly ingested", async () => {
    mocks.ingestMessage.mockResolvedValueOnce(false);
    expect(await pollMailboxOnce(support)).toMatchObject({ ingested: 2, error: null });
    expect(mocks.updateSyncCursor).toHaveBeenCalledWith(support.id, "cursor-three");
  });

  it("isolates permission and transient failures from other mailboxes", async () => {
    const personal = mailbox("personal");
    const unavailable = mailbox("unavailable");
    const denied = new MailboxRequestError("ErrorAccessDenied", 403);
    const transient = new MailboxRequestError("Too many requests", 429);
    mocks.listMailboxConnections.mockResolvedValue([support, unavailable, personal]);
    mocks.getNewMessages.mockImplementation(async (_token, _cursor, mailboxAddress) => {
      if (mailboxAddress === support.mailboxAddress) throw denied;
      if (mailboxAddress === unavailable.mailboxAddress) throw transient;
      return { messages: [message("one")], nextCursor: "cursor-one" };
    });

    expect(await pollAllMailboxes()).toEqual([
      { id: support.id, mailboxAddress: support.mailboxAddress, ingested: 0, error: denied.message },
      { id: unavailable.id, mailboxAddress: unavailable.mailboxAddress, ingested: 0, error: transient.message },
      { id: personal.id, mailboxAddress: personal.mailboxAddress, ingested: 1, error: null },
    ]);
    expect(mocks.listMailboxConnections).toHaveBeenCalledWith("active");
    expect(mocks.ingestMessage).toHaveBeenCalledExactlyOnceWith(personal.id, message("one"));
    expect(mocks.syncOutlookSent).toHaveBeenCalledWith(personal, "app-token", undefined);
    expect(mocks.recordPollResult).toHaveBeenCalledWith(support.id, { error: denied });
    expect(mocks.recordPollResult).toHaveBeenCalledWith(unavailable.id, { error: transient });
    expect(mocks.recordPollResult).toHaveBeenCalledWith(personal.id, { error: null });
  });
});
