import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { ticketMessages, tickets } from "@/lib/db/schema";
import { addInboundMessage, createTestTicket } from "@/lib/test-helpers/tickets";
import { createTestUser } from "@/lib/test-helpers/users";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), getRecipients: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/mailbox/access-token", () => ({ getAccessToken: vi.fn(async () => "test-token") }));
vi.mock("@/lib/ingestion/providers", () => ({ getMailProvider: () => ({ getRecipients: mocks.getRecipients }) }));

const source = {
  from: { address: "customer@example.test" }, replyTo: [],
  to: [{ address: "support@example.test" }], cc: [{ address: "friend@example.org", name: "Friend" }],
};
const saved = { ...source, cc: [{ address: "saved@example.org" }] };

describe("ticket recipient backfill", () => {
  let ticketId: string;
  let messageId: string;
  const call = () => POST(new Request("http://localhost/recipients", { method: "POST" }), {
    params: Promise.resolve({ ticketId }),
  });
  async function storedRecipients() {
    const [message] = await db.select().from(ticketMessages).where(eq(ticketMessages.id, messageId));
    return message.recipients;
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: await createTestUser("admin"), role: "admin" } });
    mocks.getRecipients.mockResolvedValue(source);
    ticketId = await createTestTicket({});
    messageId = await addInboundMessage(ticketId, "Please help.");
  });

  afterEach(async () => {
    await db.delete(tickets).where(eq(tickets.id, ticketId));
  });

  it("requires a session and follows ticket assignment for agents", async () => {
    mocks.getSession.mockResolvedValueOnce(null);
    expect((await call()).status).toBe(401);

    const agentId = await createTestUser();
    mocks.getSession.mockResolvedValue({ user: { id: agentId, role: "agent" } });
    expect((await call()).status).toBe(404);
    expect(mocks.getRecipients).not.toHaveBeenCalled();
    expect(await storedRecipients()).toBeNull();

    await db.update(tickets).set({ assignedToUserId: agentId }).where(eq(tickets.id, ticketId));
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ [messageId]: { to: [], cc: source.cc } });
  });

  it("saves missing recipients once across concurrent and later requests", async () => {
    const responses = await Promise.all([call(), call()]);
    responses.push(await call());
    for (const response of responses) {
      expect(await response.json()).toEqual({ [messageId]: { to: [], cc: source.cc } });
    }
    expect(await storedRecipients()).toEqual(source);
    expect(mocks.getRecipients).toHaveBeenCalledTimes(1);
  });

  it("keeps recipients written while the mailbox read is in flight", async () => {
    mocks.getRecipients.mockImplementationOnce(async () => {
      await db.update(ticketMessages).set({ recipients: saved }).where(eq(ticketMessages.id, messageId));
      return source;
    });
    expect(await (await call()).json()).toEqual({ [messageId]: { to: [], cc: saved.cc } });
    expect(await storedRecipients()).toEqual(saved);
  });

  it("leaves missing recipients null when the mailbox is unavailable", async () => {
    mocks.getRecipients.mockRejectedValue(new Error("Mailbox unavailable"));
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(await storedRecipients()).toBeNull();
  });
});
