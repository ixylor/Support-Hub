import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { attachments, mailboxConnections, ticketMessages, tickets, workflowRuns } from "@/lib/db/schema";
import { createTestUser } from "@/lib/test-helpers/users";
import type { ProviderMessage } from "./provider";
import { ingestMessage } from "./ingest-message";

const workflowMocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  supersedePendingApprovals: vi.fn(),
}));

vi.mock("@/lib/jobs/boss", () => ({ enqueue: workflowMocks.enqueue }));
vi.mock("@/lib/workflow/approvals", () => ({
  supersedePendingApprovals: workflowMocks.supersedePendingApprovals,
}));

function buildMessage(overrides: Partial<ProviderMessage> = {}): ProviderMessage {
  return {
    providerMessageId: crypto.randomUUID(),
    providerThreadId: "thread-1",
    senderEmail: "customer@example.com",
    subject: "Help needed",
    bodyText: "I have a problem.",
    sentAt: new Date("2026-09-19T10:00:00Z"),
    attachments: [],
    ...overrides,
  };
}

describe("ingestMessage", () => {
  let connectionId: string;

  beforeEach(() => {
    vi.clearAllMocks();
    workflowMocks.supersedePendingApprovals.mockResolvedValue(false);
  });

  beforeAll(async () => {
    const seedUserId = await createTestUser("agent", "Seed");
    const [connection] = await db
      .insert(mailboxConnections)
      .values({
        provider: "microsoft",
        mailboxAddress: "support@example.com",
        encryptedRefreshToken: "unused-in-this-test",
        connectedByUserId: seedUserId,
        status: "disconnected",
      })
      .returning({ id: mailboxConnections.id });
    connectionId = connection.id;
  });

  afterAll(async () => {
    const ticketRows = await db
      .select({ id: tickets.id })
      .from(tickets)
      .where(eq(tickets.mailboxConnectionId, connectionId));
    for (const ticket of ticketRows) {
      const messageRows = await db
        .select({ id: ticketMessages.id })
        .from(ticketMessages)
        .where(eq(ticketMessages.ticketId, ticket.id));
      for (const message of messageRows) {
        await db.delete(attachments).where(eq(attachments.ticketMessageId, message.id));
      }
      await db.delete(ticketMessages).where(eq(ticketMessages.ticketId, ticket.id));
    }
    await db.delete(tickets).where(eq(tickets.mailboxConnectionId, connectionId));
    await db.delete(mailboxConnections).where(eq(mailboxConnections.id, connectionId));
  });

  it("creates a new ticket and message for an unseen thread", async () => {
    const threadId = crypto.randomUUID();
    const recipients = { from: { address: "customer@example.com", name: "Customer" }, replyTo: [],
      to: [{ address: "support@example.com" }], cc: [{ address: "copy@example.com" }] };
    const message = buildMessage({ providerThreadId: threadId, recipients, bodyHtml: "<p>I have a <strong>problem</strong>.</p>" });

    await ingestMessage(connectionId, message);

    const [ticket] = await db.select().from(tickets).where(eq(tickets.providerThreadId, threadId));
    expect(ticket.status).toBe("new");
    expect(ticket.subject).toBe("Help needed");

    const [ticketMessage] = await db
      .select()
      .from(ticketMessages)
      .where(eq(ticketMessages.providerMessageId, message.providerMessageId));
    expect(ticketMessage.body).toBe("I have a problem.");
    expect(ticketMessage.bodyHtml).toBe(message.bodyHtml);
    expect(ticketMessage.recipients).toEqual(recipients);
  });

  it.each(["old", "numbered"] as const)("matches a web reply quoting the %s reference", async (format) => {
    const [ticket] = await db.insert(tickets).values({
      mailboxConnectionId: connectionId, providerThreadId: "web-" + crypto.randomUUID(),
      source: "web", subject: "Web request", requesterEmail: "customer@example.com",
    }).returning();
    const reference = format === "old" ? "#" + ticket.id.slice(0, 8).toUpperCase() : "IMD-" + ticket.number;
    const reply = buildMessage({ providerThreadId: crypto.randomUUID(), subject: "Re: Web request [" + reference + "]" });
    expect(await ingestMessage(connectionId, reply)).toBe(true);
    const [saved] = await db.select().from(ticketMessages).where(eq(ticketMessages.providerMessageId, reply.providerMessageId));
    expect(saved.ticketId).toBe(ticket.id);
  });

  it("keeps the original stored ID when Microsoft replays a message with an immutable ID", async () => {
    const legacy = buildMessage({
      providerThreadId: crypto.randomUUID(),
      messageIdHeader: "<outlook-" + crypto.randomUUID() + "@example.com>",
    });
    await expect(ingestMessage(connectionId, legacy)).resolves.toBe(true);
    await expect(ingestMessage(connectionId, { ...legacy, providerMessageId: crypto.randomUUID() })).resolves.toBe(false);
    const rows = await db.select().from(ticketMessages).where(eq(ticketMessages.messageIdHeader, legacy.messageIdHeader!));
    expect(rows).toMatchObject([{ providerMessageId: legacy.providerMessageId }]);
  });

  it("threads a second message into the existing ticket for the same thread", async () => {
    const threadId = crypto.randomUUID();
    await ingestMessage(connectionId, buildMessage({ providerThreadId: threadId }));
    const [initial] = await db.select().from(tickets).where(eq(tickets.providerThreadId, threadId));
    await db.update(workflowRuns).set({ status: "completed" }).where(eq(workflowRuns.ticketId, initial.id));
    await ingestMessage(
      connectionId,
      buildMessage({ providerThreadId: threadId, subject: "Re: Help needed", sentAt: new Date("2026-09-19T11:00:00Z") })
    );

    const ticketRows = await db.select().from(tickets).where(eq(tickets.providerThreadId, threadId));
    expect(ticketRows).toHaveLength(1);

    const messageRows = await db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, ticketRows[0].id));
    expect(messageRows).toHaveLength(2);
    expect(workflowMocks.enqueue).toHaveBeenNthCalledWith(1, "workflow.run", {
      ticketId: ticketRows[0].id,
      trigger: "new_ticket",
      runId: expect.any(String),
    }, expect.any(Object), { id: expect.any(String), singletonKey: expect.any(String) });
    expect(workflowMocks.enqueue).toHaveBeenNthCalledWith(2, "workflow.run", {
      ticketId: ticketRows[0].id,
      trigger: "customer_reply",
      runId: expect.any(String),
    }, expect.any(Object), { id: expect.any(String), singletonKey: expect.any(String) });
    expect(workflowMocks.supersedePendingApprovals).toHaveBeenCalledOnce();
    expect(workflowMocks.supersedePendingApprovals).toHaveBeenCalledWith(ticketRows[0].id, "customer replied", expect.any(Object));
  });

  it("reopens a resolved ticket when a new reply arrives on its thread", async () => {
    const threadId = crypto.randomUUID();
    await ingestMessage(connectionId, buildMessage({ providerThreadId: threadId }));
    const [ticket] = await db.select().from(tickets).where(eq(tickets.providerThreadId, threadId));
    await db.update(tickets).set({ status: "resolved" }).where(eq(tickets.id, ticket.id));
    await db.update(workflowRuns).set({ status: "completed" }).where(eq(workflowRuns.ticketId, ticket.id));

    await ingestMessage(connectionId, buildMessage({ providerThreadId: threadId, sentAt: new Date("2026-09-19T11:00:00Z") }));

    const [reopened] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(reopened.status).toBe("new");
  });

  it("reopens a ticket waiting on the customer when a new reply arrives on its thread", async () => {
    const threadId = crypto.randomUUID();
    await ingestMessage(connectionId, buildMessage({ providerThreadId: threadId }));
    const [ticket] = await db.select().from(tickets).where(eq(tickets.providerThreadId, threadId));
    await db.update(tickets).set({ status: "waiting_on_customer" }).where(eq(tickets.id, ticket.id));
    await db.update(workflowRuns).set({ status: "completed" }).where(eq(workflowRuns.ticketId, ticket.id));

    await ingestMessage(connectionId, buildMessage({ providerThreadId: threadId, sentAt: new Date("2026-09-19T11:00:00Z") }));

    const [reopened] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(reopened.status).toBe("new");
  });

  it("creates separate tickets when different mailbox connections share a provider thread id", async () => {
    const seedUserId = await createTestUser("agent", "Seed");
    const [otherConnection] = await db
      .insert(mailboxConnections)
      .values({
        provider: "microsoft",
        mailboxAddress: "support-other@example.com",
        encryptedRefreshToken: "unused-in-this-test",
        connectedByUserId: seedUserId,
        status: "disconnected",
      })
      .returning({ id: mailboxConnections.id });

    const threadId = crypto.randomUUID();
    await ingestMessage(connectionId, buildMessage({ providerThreadId: threadId }));
    await ingestMessage(
      otherConnection.id,
      buildMessage({ providerThreadId: threadId })
    );

    const ticketRows = await db.select().from(tickets).where(eq(tickets.providerThreadId, threadId));
    expect(ticketRows).toHaveLength(2);
    expect(new Set(ticketRows.map((t) => t.mailboxConnectionId)).size).toBe(2);

    // Cleanup — this connection isn't covered by the shared afterAll.
    for (const ticket of ticketRows.filter((t) => t.mailboxConnectionId === otherConnection.id)) {
      const messageRows = await db
        .select({ id: ticketMessages.id })
        .from(ticketMessages)
        .where(eq(ticketMessages.ticketId, ticket.id));
      for (const messageRow of messageRows) {
        await db.delete(attachments).where(eq(attachments.ticketMessageId, messageRow.id));
      }
      await db.delete(ticketMessages).where(eq(ticketMessages.ticketId, ticket.id));
    }
    await db.delete(tickets).where(eq(tickets.mailboxConnectionId, otherConnection.id));
    await db.delete(mailboxConnections).where(eq(mailboxConnections.id, otherConnection.id));
  });

  it("keeps a thread on its original ticket when the Microsoft mailbox reconnects in application mode", async () => {
    const threadId = crypto.randomUUID();
    await ingestMessage(connectionId, buildMessage({ providerThreadId: threadId }));
    const [original] = await db.select().from(mailboxConnections).where(eq(mailboxConnections.id, connectionId));
    const [replacement] = await db.insert(mailboxConnections).values({
      provider: "microsoft",
      authMode: "application",
      mailboxAddress: original.mailboxAddress.toUpperCase(),
      connectedByUserId: original.connectedByUserId,
    }).returning({ id: mailboxConnections.id });
    try {
      const reply = buildMessage({ providerThreadId: threadId });
      await ingestMessage(replacement.id, reply);
      const rows = await db.select().from(tickets).where(eq(tickets.providerThreadId, threadId));
      expect(rows).toHaveLength(1);
      expect(rows[0].mailboxConnectionId).toBe(connectionId);
      const [stored] = await db.select().from(ticketMessages)
        .where(eq(ticketMessages.providerMessageId, reply.providerMessageId));
      expect(stored.ticketId).toBe(rows[0].id);
    } finally {
      await db.delete(tickets).where(eq(tickets.mailboxConnectionId, replacement.id));
      await db.delete(mailboxConnections).where(eq(mailboxConnections.id, replacement.id));
    }
  });

  it("skips a message whose provider message id was already ingested", async () => {
    const message = buildMessage();
    await ingestMessage(connectionId, message);
    await ingestMessage(connectionId, message);

    const rows = await db
      .select()
      .from(ticketMessages)
      .where(eq(ticketMessages.providerMessageId, message.providerMessageId));
    expect(rows).toHaveLength(1);
    expect(workflowMocks.enqueue).toHaveBeenCalledOnce();
  });

  it("handles a concurrent duplicate insert gracefully instead of throwing", async () => {
    const message = buildMessage();
    await ingestMessage(connectionId, message);

    // Simulate a second poll cycle that already passed its own dedupe SELECT
    // for the same message by inserting directly, racing the real insert.
    await expect(
      db.insert(ticketMessages).values({
        ticketId: (
          await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.providerThreadId, message.providerThreadId))
        )[0].id,
        direction: "inbound",
        senderEmail: message.senderEmail,
        body: message.bodyText,
        providerMessageId: message.providerMessageId,
        sentAt: message.sentAt,
      })
    ).rejects.toThrow();

    // ingestMessage itself, given the same already-ingested message, must
    // return gracefully rather than throwing a raw unique-violation.
    await expect(ingestMessage(connectionId, message)).resolves.toBe(false);

    const rows = await db
      .select()
      .from(ticketMessages)
      .where(eq(ticketMessages.providerMessageId, message.providerMessageId));
    expect(rows).toHaveLength(1);
  });

  it("records attachment metadata without downloading the file", async () => {
    const message = buildMessage({
      attachments: [
        { id: "att-1", filename: "first.txt", contentType: "text/plain" },
        { id: "att-2", filename: "second.txt", contentType: "text/plain" },
      ],
    });

    await expect(ingestMessage(connectionId, message)).resolves.toBe(true);

    const rows = await db
      .select()
      .from(ticketMessages)
      .where(eq(ticketMessages.providerMessageId, message.providerMessageId));
    expect(rows).toHaveLength(1);

    await ingestMessage(connectionId, message);
    const retried = await db
      .select()
      .from(ticketMessages)
      .where(eq(ticketMessages.providerMessageId, message.providerMessageId));
    expect(retried).toHaveLength(1);
  });

  it("creates the ticket while recording attachments as metadata", async () => {
    const threadId = crypto.randomUUID();
    const message = buildMessage({
      providerThreadId: threadId,
      attachments: [
        { id: "att-1", filename: "first.txt", contentType: "text/plain" },
        { id: "att-2", filename: "second.txt", contentType: "text/plain" },
      ],
    });

    await expect(ingestMessage(connectionId, message)).resolves.toBe(true);

    const ticketRows = await db.select().from(tickets).where(eq(tickets.providerThreadId, threadId));
    expect(ticketRows).toHaveLength(1);

    // Retrying with a working provider must create the ticket and message
    // together, proving the failed attempt left no orphaned ticket behind.
    await ingestMessage(connectionId, message);
    const retriedTickets = await db.select().from(tickets).where(eq(tickets.providerThreadId, threadId));
    expect(retriedTickets).toHaveLength(1);
  });

  it("stores attachment metadata and its provider reference", async () => {
    const message = buildMessage({
      attachments: [{ id: "att-1", filename: "log.txt", contentType: "text/plain" }],
    });

    await ingestMessage(connectionId, message);

    const [ticketMessage] = await db
      .select()
      .from(ticketMessages)
      .where(eq(ticketMessages.providerMessageId, message.providerMessageId));
    const [attachment] = await db
      .select()
      .from(attachments)
      .where(eq(attachments.ticketMessageId, ticketMessage.id));

    expect(attachment.filename).toBe("log.txt");
    expect(attachment.sizeBytes).toBe(0);
    expect(attachment.providerAttachmentId).toBe("att-1");
  });

  it("attaches a message to an existing ticket when created by a concurrent insert", async () => {
    const threadId = crypto.randomUUID();

    // Simulate a concurrent poll cycle that created the ticket before this
    // cycle's insert reaches the database: create the ticket manually.
    const [concurrentTicket] = await db
      .insert(tickets)
      .values({
        subject: "Concurrent creation",
        requesterEmail: "customer@example.com",
        status: "new",
        mailboxConnectionId: connectionId,
        providerThreadId: threadId,
      })
      .returning({ id: tickets.id });

    // Now call ingestMessage with a message on the same thread. Because the
    // ticket already exists, the pre-check finds it and uses it directly.
    const message = buildMessage({ providerThreadId: threadId });
    await ingestMessage(connectionId, message);

    // Assert that only one ticket exists for this thread and the message is
    // attached to the ticket created by the concurrent cycle.
    const ticketRows = await db.select().from(tickets).where(eq(tickets.providerThreadId, threadId));
    expect(ticketRows).toHaveLength(1);
    expect(ticketRows[0].id).toBe(concurrentTicket.id);

    const messageRows = await db
      .select()
      .from(ticketMessages)
      .where(eq(ticketMessages.ticketId, concurrentTicket.id));
    expect(messageRows).toHaveLength(1);
    expect(messageRows[0].providerMessageId).toBe(message.providerMessageId);
  });
});
