import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { ticketApprovals, ticketMessages, ticketSendAttempts, tickets } from "@/lib/db/schema";
import { ingestMessage } from "@/lib/ingestion/ingest-message";
import { getMailboxConnection } from "@/lib/mailbox/connection";
import { createMicrosoftGraphTransport } from "@/lib/mail/transports/microsoft-graph";
import { addInboundMessage, createTestTicket } from "@/lib/test-helpers/tickets";
import { ReplyPreparationError, type MailTransport } from "@/lib/mail/transport";
import type { WorkflowState } from "../state";
import { SendFailedError, sendNode } from "./send";

vi.mock("@/lib/mailbox/access-token", () => ({ getAccessToken: vi.fn(async () => "test-token") }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: vi.fn() }));

// provider_message_id is unique across the whole table, and this file's
// tests share one database with no reset between them (see
// vitest.global-setup.ts). Scoping the counter to the module rather than to
// each fakeTransport() instance is what keeps every send in this file from
// colliding on "<outbound-1@...>".
let messageSequence = 0;

function fakeTransport(): MailTransport & { sent: unknown[] } {
  const sent: unknown[] = [];
  return {
    sent,
    async send(message) {
      sent.push(message);
      messageSequence += 1;
      return {
        delivery: "sent",
        messageIdHeader: `<outbound-${messageSequence}@mail.example.test>`,
        providerMessageId: `<outbound-${messageSequence}@mail.example.test>`,
      };
    },
    async verify() {},
  };
}

describe("send node", () => {
  afterEach(() => vi.unstubAllGlobals());
  let ticketId: string;
  // ticket_send_attempts.approval_id is unique across the whole table, not
  // scoped to a ticket — a fixed id reused across tests would make every
  // test after the first collide with the claim the previous test made, for
  // an entirely different ticket. Each test gets its own.
  let approvalId: string;

  beforeEach(async () => {
    ticketId = await createTestTicket({ subject: "Login is not working" });
    await addInboundMessage(ticketId, "I cannot sign in.", "<inbound-1@mail.example.test>");
    await db.update(ticketMessages).set({ recipients: { from: { address: "customer@example.test" }, replyTo: [], to: [], cc: [] } })
      .where(eq(ticketMessages.ticketId, ticketId));
    approvalId = randomUUID();
  });

  function state(): WorkflowState {
    return {
      ticketId,
      inboundMessageId: undefined,
      graphThreadId: "thread-1",
      subject: "Login is not working",
      requesterEmail: "customer@example.test",
      thread: [
        {
          direction: "inbound",
          senderEmail: "customer@example.test",
          body: "I cannot sign in.",
          messageIdHeader: "<inbound-1@mail.example.test>",
          sentAt: new Date(),
        },
      ],
      triage: null,
      kbHits: [],
      route: null,
      outbound: { kind: "answer", body: "Reset your password.", citedChunkIds: [], confidence: 0.9 },
      feedback: null,
      draftAttempts: 1,
      infoRounds: 0,
      endReason: null,
      pendingApproval: null,
      verdict: null,
    } as WorkflowState;
  }

  const approve = {
    decision: "approve" as const,
    editedBody: null,
    feedback: null,
    overrideAction: null,
  };

  it("rebinds a web draft, then uses a reply draft on the customer's email", async () => {
    const syntheticThread = "web-" + randomUUID();
    const syntheticMessage = "web-" + randomUUID();
    const [ticket] = await db.update(tickets).set({ source: "web", providerThreadId: syntheticThread })
      .where(eq(tickets.id, ticketId)).returning();
    await db.update(ticketMessages).set({ providerMessageId: syntheticMessage, messageIdHeader: null })
      .where(eq(ticketMessages.ticketId, ticketId));
    const connection = await getMailboxConnection(ticket.mailboxConnectionId);
    const transport = createMicrosoftGraphTransport({ ...connection!, sendMode: "draft" });
    const conversationId = randomUUID();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "web-first-draft", conversationId, internetMessageId: "<first@example.test>" }))
      .mockResolvedValueOnce(Response.json({ value: [{ id: "customer/id" }] }))
      .mockResolvedValueOnce(Response.json({ id: "web-second-draft", conversationId }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    const first = state();
    first.thread[0] = { ...first.thread[0], providerMessageId: syntheticMessage, messageIdHeader: null };
    await expect(sendNode(first, { ...approve, approvalId }, transport)).resolves.toMatchObject({ delivery: "drafted" });
    const [rebound] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
    expect(rebound.providerThreadId).toBe(conversationId);
    const [outbound] = await db.select().from(ticketMessages).where(eq(ticketMessages.providerMessageId, "web-first-draft"));
    expect(outbound).toMatchObject({ ticketId, messageIdHeader: "<first@example.test>", delivery: "drafted" });

    const inbound = {
      providerMessageId: "customer/id", providerThreadId: conversationId,
      senderEmail: ticket.requesterEmail, subject: ticket.subject, bodyText: "I tried that but it is still failing.",
      sentAt: new Date(), attachments: [],
    };
    expect(await ingestMessage(ticket.mailboxConnectionId, inbound)).toBe(true);
    const [saved] = await db.select().from(ticketMessages).where(eq(ticketMessages.providerMessageId, inbound.providerMessageId));
    expect(saved.ticketId).toBe(ticketId);
    const second = state();
    second.thread = [first.thread[0], { ...first.thread[0], ...saved, direction: "inbound" }];
    await expect(sendNode(second, { ...approve, approvalId: randomUUID() }, transport)).resolves.toMatchObject({ delivery: "drafted" });
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      "/v1.0/users/support%40example.test/messages",
      "/v1.0/users/support%40example.test/messages",
      "/v1.0/users/support%40example.test/messages/customer%2Fid/createReplyAll",
      "/v1.0/users/support%40example.test/messages/web-second-draft",
    ]);
  });

  it("reuses the approved recipient lists after a clean failure", async () => {
    const recipients = { to: [{ address: "other@example.test" }], cc: [{ address: "copy@example.test" }] };
    await db.insert(ticketApprovals).values({
      id: approvalId, ticketId, graphThreadId: "thread-1", kind: "send_email",
      status: "decided", decision: "approve", confidence: "1", proposal: { recipients },
    });
    const transport = fakeTransport();
    const send = vi.spyOn(transport, "send").mockRejectedValueOnce(new ReplyPreparationError("Could not prepare reply."));
    await expect(sendNode(state(), { ...approve, approvalId }, transport)).rejects.toThrow(SendFailedError);
    await expect(sendNode(state(), { ...approve, approvalId }, transport)).resolves.toMatchObject({ delivery: "sent" });
    expect(send).toHaveBeenCalledTimes(2);
    for (const [message] of send.mock.calls) expect(message).toMatchObject(recipients);
    const [row] = await db.select().from(ticketMessages).where(eq(ticketMessages.approvalId, approvalId));
    expect(row.recipients).toMatchObject(recipients);
  });

  it("sends nothing when nobody chose recipients and the full list cannot be read", async () => {
    await db.update(ticketMessages).set({ recipients: null }).where(eq(ticketMessages.ticketId, ticketId));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    const transport = fakeTransport();
    await expect(sendNode(state(), { ...approve, approvalId }, transport)).rejects.toBeInstanceOf(SendFailedError);
    expect(transport.sent).toHaveLength(0);
    expect(await db.select().from(ticketSendAttempts).where(eq(ticketSendAttempts.approvalId, approvalId))).toHaveLength(0);
  });

  it("sends the draft, threading it onto the last inbound message", async () => {
    const transport = fakeTransport();

    await sendNode(state(), { ...approve, approvalId }, transport);

    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]).toMatchObject({
      to: [{ address: "customer@example.test" }],
      subject: "Re: Login is not working",
      bodyText: "Reset your password.",
      inReplyTo: "<inbound-1@mail.example.test>",
      references: ["<inbound-1@mail.example.test>"],
    });
  });

  it("sends the reviewer's edit rather than the original", async () => {
    const transport = fakeTransport();

    await sendNode(
      state(),
      { decision: "edit", editedBody: "\n \n  A warmer reply.\n\n\n\tSupport  \n", feedback: null, overrideAction: null, approvalId },
      transport
    );

    expect(transport.sent[0]).toMatchObject({ bodyText: "  A warmer reply.\n\n\n\tSupport  " });
  });

  it("stores and reuses the receipt for a formatted edit", async () => {
    const transport = fakeTransport();
    const editedBodyHtml = "<p><strong>Updated reply.</strong></p>";
    const verdict = { ...approve, approvalId, decision: "edit" as const, editedBody: "Updated reply.", editedBodyHtml };
    const sent = await sendNode(state(), verdict, transport);
    expect(await sendNode(state(), verdict, transport)).toEqual(sent);
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]).toMatchObject({ bodyText: "Updated reply.", bodyHtml: editedBodyHtml });
    const [message] = await db.select().from(ticketMessages).where(eq(ticketMessages.id, sent.sentMessageId!));
    expect(message).toMatchObject({ body: "Updated reply.", bodyHtml: editedBodyHtml });
  });

  it("does not prefix a subject that already says Re:", async () => {
    const transport = fakeTransport();
    const withRe = { ...state(), subject: "Re: Login is not working" };

    await sendNode(withRe, { ...approve, approvalId }, transport);

    expect(transport.sent[0]).toMatchObject({ subject: "Re: Login is not working" });
  });

  it("records the outbound message and a completed send attempt", async () => {
    const transport = fakeTransport();

    await sendNode(state(), { ...approve, approvalId }, transport);

    const [row] = await db
      .select()
      .from(ticketMessages)
      .where(
        and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.direction, "outbound"))
      );
    expect(row.body).toBe("Reset your password.");
    expect(row.approvalId).toBe(approvalId);
    // The exact sequence number depends on how many sends happened earlier
    // in this file (see messageSequence above) — what matters is that the
    // header the transport actually returned is what got persisted.
    expect(row.messageIdHeader).toMatch(/^<outbound-\d+@mail\.example\.test>$/);
    // ingest-message.ts records the party that actually authored the message
    // (message.senderEmail, the customer, for an inbound row) rather than
    // "the other side of the conversation" — the same convention applied to
    // an outbound row means the mailbox that sent it, not the customer it
    // was sent to. createTestTicket's default mailbox is support@example.test.
    expect(row.senderEmail).toBe("support@example.test");

    const [attempt] = await db
      .select()
      .from(ticketSendAttempts)
      .where(eq(ticketSendAttempts.approvalId, approvalId));
    expect(attempt.status).toBe("sent");
    expect(attempt.messageIdHeader).toBe(row.messageIdHeader);
    expect(attempt.completedAt).not.toBeNull();
  });

  it("is idempotent: a retried job sends once", async () => {
    const transport = fakeTransport();

    await sendNode(state(), { ...approve, approvalId }, transport);
    await sendNode(state(), { ...approve, approvalId }, transport);

    expect(transport.sent).toHaveLength(1);

    const rows = await db
      .select()
      .from(ticketMessages)
      .where(
        and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.direction, "outbound"))
      );
    expect(rows).toHaveLength(1);
  });

  it("claims the send before calling the transport, so a losing claim never reaches it", async () => {
    // Simulates another run having already claimed this exact send — the
    // scenario the unique constraint on approval_id exists to catch, tested
    // directly rather than only inferred from a sequential retry.
    await db.insert(ticketSendAttempts).values({ ticketId, approvalId, status: "sending" });

    const send = vi.fn(async () => ({
      messageIdHeader: "<should-not-be-sent@mail.example.test>",
      providerMessageId: "<should-not-be-sent@mail.example.test>",
      delivery: "sent" as const,
    }));
    const transport: MailTransport = { send, async verify() {} };

    const result = await sendNode(state(), { ...approve, approvalId }, transport);

    expect(send).not.toHaveBeenCalled();
    // Nothing has completed for this approval yet, so there is no message to
    // hand back — the caller should not mistake this for a successful send.
    expect(result.sentMessageId).toBeNull();
  });

  it("records a failed attempt when the transport rejects, and creates no outbound message", async () => {
    const send = vi.fn(async () => {
      throw new Error("mail provider timeout");
    });
    const transport: MailTransport = { send, async verify() {} };

    await expect(sendNode(state(), { ...approve, approvalId }, transport)).rejects.toBeInstanceOf(
      SendFailedError
    );

    expect(send).toHaveBeenCalledTimes(1);

    const [attempt] = await db
      .select()
      .from(ticketSendAttempts)
      .where(eq(ticketSendAttempts.approvalId, approvalId));
    expect(attempt.status).toBe("failed");
    expect(attempt.errorText).toContain("mail provider timeout");
    expect(attempt.completedAt).not.toBeNull();

    const rows = await db
      .select()
      .from(ticketMessages)
      .where(
        and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.direction, "outbound"))
      );
    expect(rows).toHaveLength(0);
  });
});
