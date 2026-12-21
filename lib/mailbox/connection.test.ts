import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mailboxConnections } from "@/lib/db/schema";
import { createTestUser } from "@/lib/test-helpers/users";
import { decryptSecret } from "@/lib/secrets/crypto";
import {
  addApplicationMailbox, connectMailbox, disconnectMailbox, getActiveConnectionForMailbox, getMailboxConnection,
  getMailboxReadiness, listMailboxConnections, MailboxAlreadyConnectedError, recordPollResult, updateSyncCursor,
} from "./connection";
import { MailboxRequestError } from "./errors";

const mocks = vi.hoisted(() => ({
  getMicrosoftCredentials: vi.fn(),
  getMicrosoftAccessToken: vi.fn(),
  verifyMicrosoftMailbox: vi.fn(),
}));
vi.mock("./access-token", () => ({ getMicrosoftCredentials: mocks.getMicrosoftCredentials }));
vi.mock("@/lib/ingestion/providers/microsoft-graph", () => mocks);

describe("mailbox connection store", () => {
  let userId: string;

  beforeAll(async () => {
    userId = await createTestUser();
  });

  afterEach(async () => {
    vi.resetAllMocks();
    await db.delete(mailboxConnections).where(eq(mailboxConnections.connectedByUserId, userId));
  });

  function add(mailboxAddress: string) {
    return addApplicationMailbox({ provider: "microsoft", mailboxAddress, connectedByUserId: userId });
  }

  it("verifies access before inserting an application mailbox with a fresh cursor", async () => {
    mocks.getMicrosoftAccessToken.mockResolvedValue("app-token");
    mocks.verifyMicrosoftMailbox.mockImplementation(async () => {
      const rows = await db.select().from(mailboxConnections).where(eq(mailboxConnections.connectedByUserId, userId));
      expect(rows).toHaveLength(0);
    });
    const before = Date.now();
    const connection = await add("support@example.com");
    expect(mocks.verifyMicrosoftMailbox).toHaveBeenCalledWith("app-token", "support@example.com");
    expect(await getMailboxConnection(connection.id)).toMatchObject({
      provider: "microsoft", authMode: "application", status: "active",
      encryptedRefreshToken: null, lastPolledAt: null, lastError: null,
    });
    expect(Date.parse(connection.syncCursor!)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(connection.syncCursor!)).toBeLessThanOrEqual(Date.now());
  });

  it("surfaces access errors without inserting a connection", async () => {
    mocks.verifyMicrosoftMailbox.mockRejectedValue(new MailboxRequestError("ErrorAccessDenied", 403));
    await expect(add("support@example.com")).rejects.toThrow("ErrorAccessDenied");
    const rows = (await listMailboxConnections()).filter((row) => row.connectedByUserId === userId);
    expect(rows).toHaveLength(0);
  });

  it("supports Google alongside Microsoft, and rejects duplicate active addresses case-insensitively", async () => {
    const first = await add("support@example.com");
    const second = await add("agent@example.com");
    await connectMailbox({
      provider: "google", mailboxAddress: "support@example.com",
      refreshToken: "refresh-token-value", connectedByUserId: userId,
    });
    await expect(add("SUPPORT@example.com")).rejects.toBeInstanceOf(MailboxAlreadyConnectedError);
    const active = (await listMailboxConnections("active")).filter((row) => row.connectedByUserId === userId);
    expect(active).toHaveLength(3);
    const google = active.find((row) => row.provider === "google");
    expect(google?.authMode).toBe("delegated");
    expect(decryptSecret(google!.encryptedRefreshToken!)).toBe("refresh-token-value");

    expect(await disconnectMailbox(first.id)).toBe(true);
    expect(await getMailboxConnection(first.id)).toMatchObject({ status: "disconnected" });
    expect(await getMailboxConnection(second.id)).toMatchObject({ status: "active" });
    await expect(add("SUPPORT@example.com")).resolves.toMatchObject({ status: "active" });
  });

  it("records poll health and marks only access failures as errored", async () => {
    const connection = await add("support@example.com");
    const { id } = connection;
    expect(getMailboxReadiness([connection])).toEqual({ ready: false, description: "Connected, not checked yet" });
    await updateSyncCursor(id, "2026-09-19T10:00:00Z");
    await recordPollResult(id, { error: new Error("Temporary network failure") });
    expect(await getMailboxConnection(id)).toMatchObject({
      status: "active", syncCursor: "2026-09-19T10:00:00Z",
      lastError: "Temporary network failure", lastPolledAt: expect.any(Date),
    });
    await recordPollResult(id, { error: null });
    const healthy = (await getMailboxConnection(id))!;
    expect(healthy.lastError).toBeNull();
    expect(getMailboxReadiness([healthy]).ready).toBe(true);
    expect(getMailboxReadiness([{ ...healthy, lastPolledAt: new Date(Date.now() - 3_600_001) }]).ready).toBe(false);
    await recordPollResult(id, { error: new MailboxRequestError("ErrorAccessDenied", 403) });
    expect(await getMailboxConnection(id)).toMatchObject({ status: "error", lastError: "ErrorAccessDenied" });
  });

  it("does not overwrite a disconnect that happened during polling", async () => {
    const [one, two] = await Promise.all([add("support@example.com"), add("agent@example.com")]);
    await disconnectMailbox(one.id);
    await recordPollResult(one.id, { error: new MailboxRequestError("ErrorAccessDenied", 403) });
    const rows = await db.select().from(mailboxConnections).where(inArray(mailboxConnections.id, [one.id, two.id]));
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: one.id, status: "disconnected", lastPolledAt: null }),
      expect.objectContaining({ id: two.id, status: "active", lastPolledAt: null }),
    ]));
  });

  it("resolves an older ticket's mailbox only after the same provider and address reconnect", async () => {
    const original = await add("support@example.com");
    await disconnectMailbox(original.id);
    await add("personal@example.com");
    await connectMailbox({
      provider: "google", mailboxAddress: original.mailboxAddress,
      refreshToken: "refresh-token-value", connectedByUserId: userId,
    });
    const disconnected = (await getMailboxConnection(original.id))!;
    await expect(getActiveConnectionForMailbox(disconnected)).resolves.toBeNull();

    const replacement = await add("SUPPORT@example.com");
    await expect(getActiveConnectionForMailbox(disconnected)).resolves.toMatchObject({ id: replacement.id });
  });
});
