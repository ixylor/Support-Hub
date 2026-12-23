import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { ticketApprovals, ticketMessages, ticketSendAttempts, tickets, workflowRuns } from "@/lib/db/schema";
import { addInboundMessage, createTestTicket } from "@/lib/test-helpers/tickets";
import { createTestUser } from "@/lib/test-helpers/users";
import { workflowThreadId } from "@/lib/workflow/run-availability";
import { replyDocumentToHtml, validateReplyDocument } from "@/lib/mail/reply-document";
import { POST as assign } from "../assign/route";
import { POST as decide } from "../approvals/[approvalId]/route";
import { PATCH } from "../route";
import { GET, POST } from "./route";
import { ReplyPreparationError, type OutboundMessage } from "@/lib/mail/transport";
import { ticketReference } from "@/lib/tickets/reference";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), runAgent: vi.fn(), getMailTransport: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/workflow/run-agent", () => ({ runAgent: mocks.runAgent }));
vi.mock("@/lib/mailbox/access-token", () => ({ getAccessToken: vi.fn(async () => "test-token") }));
vi.mock("@/lib/mail/transports", () => ({ getMailTransport: mocks.getMailTransport }));
vi.mock("@/lib/jobs/after-response", () => ({ drainAfterResponse: vi.fn() }));

let ticketId: string;
let inboundId: string;
const context = () => ({ params: Promise.resolve({ ticketId }) });
const recipients = { to: [{ address: "customer@example.test" }], cc: [{ address: "colleague@example.test" }] };

function request(action: string, key?: string, body = "Use the password reset link.", document?: unknown) {
  return new Request("http://localhost/reply", {
    method: "POST",
    headers: key ? { "Idempotency-Key": key } : undefined,
    body: JSON.stringify({ action, body, document, ...(action === "send" && { recipients }) }),
  });
}

async function review() {
  const [run] = await db.insert(workflowRuns).values({
    ticketId, inboundMessageId: inboundId, trigger: "manual", status: "waiting_review",
  }).returning();
  const [approval] = await db.insert(ticketApprovals).values({
    ticketId, graphThreadId: workflowThreadId(ticketId, inboundId),
    kind: "send_email", proposal: { body: "Draft" }, confidence: "0.9",
  }).returning();
  await db.update(tickets).set({ status: "pending_review" }).where(eq(tickets.id, ticketId));
  return { run, approval };
}

describe("ticket replies and review ordering", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: await createTestUser(), role: "admin" } });
    ticketId = await createTestTicket({});
    inboundId = await addInboundMessage(ticketId, "I cannot sign in.", "<original@example.test>");
    mocks.getMailTransport.mockResolvedValue({ send: mocks.send });
  });
  afterEach(async () => {
    await db.delete(tickets).where(eq(tickets.id, ticketId));
  });

  it.each(["sent", "drafted"])("returns the same %s receipt to concurrent and repeated requests", async (delivery) => {
    const key = crypto.randomUUID();
    mocks.send.mockResolvedValue({ providerMessageId: crypto.randomUUID(), messageIdHeader: null, delivery });
    const responses = await Promise.all([POST(request("send", key), context()), POST(request("send", key), context())]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const [first, second] = await Promise.all(responses.map((response) => response.json()));
    expect(second).toEqual(first);
    const repeat = await POST(request("send", key), context());
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual(first);
    expect(first).toEqual({ ok: true, messageId: expect.any(String), delivery });
    const [ticket] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
    expect(mocks.getMailTransport).toHaveBeenCalledExactlyOnceWith(ticket.mailboxConnectionId);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      inReplyTo: "<original@example.test>", threadId: ticket.providerThreadId,
    }));
    const attempts = await db.select().from(ticketSendAttempts).where(eq(ticketSendAttempts.ticketId, ticketId));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ status: delivery, idempotencyKey: key, messageId: first.messageId });
    const [message] = await db.select().from(ticketMessages).where(eq(ticketMessages.id, first.messageId));
    expect(message).toMatchObject({ delivery, senderEmail: "support@example.test", recipients });
  });

  it("requires an idempotency key, and retains the claim after an unknown delivery outcome", async () => {
    expect((await POST(request("send"), context())).status).toBe(400);
    const key = crypto.randomUUID();
    mocks.send.mockRejectedValue(new Error("Mailbox timed out"));
    expect((await POST(request("send", key), context())).status).toBe(502);
    expect((await POST(request("send", key), context())).status).toBe(502);
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it("returns stored recipients without reading the mailbox", async () => {
    await db.update(ticketMessages).set({
      recipients: { from: recipients.to[0], replyTo: [], ...recipients },
    }).where(eq(ticketMessages.id, inboundId));
    const response = await GET(new Request("http://localhost/reply"), context());
    expect(await response.json()).toEqual({ recipients, unavailable: false });
  });

  it("loads and saves legacy recipients, and reports a read failure for a missing message", async () => {
    const response = vi.fn().mockResolvedValueOnce(Response.json({
      from: { emailAddress: { address: "colleague@example.test" } },
      ccRecipients: [{ emailAddress: { address: "other@customer.test" } }],
    })).mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", response);
    const route = () => GET(new Request("http://localhost/reply"), context());
    try {
      const defaults = {
        recipients: { to: recipients.to, cc: [{ address: "colleague@example.test" }, { address: "other@customer.test" }] },
        unavailable: false,
      };
      expect(await (await route()).json()).toEqual(defaults);
      expect(await (await route()).json()).toEqual(defaults);
      expect(response).toHaveBeenCalledTimes(1);
      await db.update(ticketMessages).set({ recipients: null }).where(eq(ticketMessages.id, inboundId));
      expect(await (await route()).json()).toEqual({ recipients: { to: recipients.to, cc: [] }, unavailable: true });
      const [inbound] = await db.select().from(ticketMessages).where(eq(ticketMessages.id, inboundId));
      expect(inbound.recipients).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("can retry a clean failure with the same key", async () => {
    const key = crypto.randomUUID();
    mocks.send.mockRejectedValueOnce(new ReplyPreparationError("Could not prepare the reply."));
    mocks.send.mockResolvedValueOnce({ providerMessageId: "clean-retry", messageIdHeader: null, delivery: "sent" });
    expect((await POST(request("send", key), context())).status).toBe(502);
    expect((await POST(request("send", key), context())).status).toBe(200);
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it("records the draft id before an uncertain send and keeps the original claim", async () => {
    const key = crypto.randomUUID();
    mocks.send.mockImplementationOnce(async (message: OutboundMessage) => {
      await message.onReadyToSend?.({ providerMessageId: "uncertain-draft", messageIdHeader: null, delivery: "drafted" });
      throw new Error("Connection closed");
    });
    expect((await POST(request("send", key), context())).status).toBe(502);
    expect((await POST(request("send", key), context())).status).toBe(502);
    const [attempt] = await db.select().from(ticketSendAttempts).where(eq(ticketSendAttempts.ticketId, ticketId));
    expect(attempt).toMatchObject({ providerMessageId: "uncertain-draft", status: "failed" });
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it("sends and records the typed reply with only surrounding blank lines trimmed", async () => {
    const typed = "  Here is the fix.\n\n\n\tThanks!  ";
    mocks.send.mockResolvedValue({ providerMessageId: "formatted-manual-reply", messageIdHeader: null, delivery: "sent" });
    expect((await POST(request("send", crypto.randomUUID(), "\n \n" + typed + "\n\t"), context())).status).toBe(200);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ bodyText: typed }));
    const [message] = await db.select().from(ticketMessages).where(eq(ticketMessages.providerMessageId, "formatted-manual-reply"));
    expect(message.body).toBe(typed);
  });

  it("sends and stores server-rendered content even if the client text disagrees", async () => {
    const document = validateReplyDocument({
      type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Use the reset link.", marks: [{ type: "bold" }] }] }],
    })!;
    const bodyHtml = replyDocumentToHtml(document);
    const key = crypto.randomUUID();
    mocks.send.mockResolvedValue({ providerMessageId: "rich-manual-reply", messageIdHeader: null, delivery: "drafted" });
    const responses = await Promise.all([
      POST(request("send", key, "Different text", document), context()),
      POST(request("send", key, "Different text", document), context()),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ bodyText: "Use the reset link.", bodyHtml }));
    const [message] = await db.select().from(ticketMessages).where(eq(ticketMessages.providerMessageId, "rich-manual-reply"));
    expect(message).toMatchObject({ body: "Use the reset link.", bodyHtml, delivery: "drafted" });
  });

  it("rejects an invalid rich reply without claiming delivery", async () => {
    const badDocument = { type: "doc", content: [{ type: "image", attrs: { src: "https://example.test" } }] };
    expect((await POST(request("send", crypto.randomUUID(), "Fallback text", badDocument), context())).status).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(await db.select().from(ticketSendAttempts).where(eq(ticketSendAttempts.ticketId, ticketId))).toEqual([]);
  });

  it.each([" \n\t", "a".repeat(20001)])("rejects blank and oversized replies", async (body) => {
    expect((await POST(request("send", crypto.randomUUID(), body), context())).status).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("keeps the first web reply on its own ticket when the conversation id is already taken", async () => {
    const originalId = "web-" + crypto.randomUUID();
    await db.update(tickets).set({ source: "web", providerThreadId: originalId }).where(eq(tickets.id, ticketId));
    await db.update(ticketMessages).set({ providerMessageId: "web-" + crypto.randomUUID(), messageIdHeader: null })
      .where(eq(ticketMessages.id, inboundId));
    const otherTicketId = await createTestTicket({});
    try {
      const [other] = await db.select().from(tickets).where(eq(tickets.id, otherTicketId));
      mocks.send.mockResolvedValue({
        providerMessageId: "web-manual-outbound", providerThreadId: other.providerThreadId,
        messageIdHeader: "<web-reply@example.test>", delivery: "sent",
      });
      const response = await POST(request("send", crypto.randomUUID()), context());
      expect(response.status).toBe(200);
      const [current] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
      expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        initialWebReply: true, subject: "Re: Login is not working [" + ticketReference(current.number) + "]",
      }));
      const [saved] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
      expect(saved.providerThreadId).toBe(originalId);
      const [outbound] = await db.select().from(ticketMessages).where(eq(ticketMessages.providerMessageId, "web-manual-outbound"));
      expect(outbound).toMatchObject({ ticketId, messageIdHeader: "<web-reply@example.test>" });
    } finally {
      await db.delete(tickets).where(eq(tickets.id, otherTicketId));
    }
  });

  it("supersedes the pending review before sending and refuses a later approval", async () => {
    const { run, approval } = await review();
    mocks.send.mockResolvedValue({ providerMessageId: crypto.randomUUID(), messageIdHeader: null, delivery: "sent" });
    expect((await POST(request("send", crypto.randomUUID()), context())).status).toBe(200);
    const [saved] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id));
    expect(saved).toMatchObject({ status: "completed", error: "answered manually" });
    const verdict = await decide(new Request("http://localhost/review", {
      method: "POST", body: JSON.stringify({ decision: "approve" }),
    }), { params: Promise.resolve({ ticketId, approvalId: approval.id }) });
    expect(verdict.status).toBe(409);
    expect(await verdict.json()).toMatchObject({ code: "approval_not_pending" });
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it("blocks manual sending and drafting while the workflow is queued", async () => {
    await db.insert(workflowRuns).values({ ticketId, inboundMessageId: inboundId, trigger: "manual" });
    expect((await POST(request("send", crypto.randomUUID()), context())).status).toBe(409);
    expect((await POST(request("draft"), context())).status).toBe(409);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.runAgent).not.toHaveBeenCalled();
  });

  it("lets only one request generate a draft at a time", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<{ body: string }>();
    mocks.runAgent.mockImplementation(async () => {
      entered.resolve();
      return release.promise;
    });
    const first = POST(request("draft"), context());
    try {
      await entered.promise;
      const second = await POST(request("draft"), context());
      expect(second.status).toBe(409);
      expect(await second.json()).toEqual({ error: "A draft is already being generated." });
      expect(mocks.runAgent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        key: "manual_writer",
        userPrompt: expect.stringContaining("Customer: I cannot sign in."),
        schema: expect.objectContaining({ required: ["body"], additionalProperties: false }),
      }));
    } finally {
      release.resolve({ body: "Use the password reset link." });
      const response = await first;
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ body: "Use the password reset link." });
    }
  });

  it("does not return an empty draft when the result has no body", async () => {
    mocks.runAgent.mockResolvedValue({ response: "Use the password reset link." });
    const response = await POST(request("draft"), context());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "The draft agent returned no email body. Try drafting again." });
  });

  it("resolves with a pending review, rejects disallowed transitions and allows reopening", async () => {
    const { run, approval } = await review();
    const change = (status: string) => PATCH(new Request("http://localhost/ticket", {
      method: "PATCH", body: JSON.stringify({ status }),
    }), context());

    expect((await change("resolved")).status).toBe(200);
    const [saved] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id));
    const [retired] = await db.select().from(ticketApprovals).where(eq(ticketApprovals.id, approval.id));
    expect(saved).toMatchObject({ status: "completed", error: "ticket closed" });
    expect(retired.status).toBe("superseded");
    const assignStatus = (status: string) => assign(new Request("http://localhost/assign", {
      method: "POST", body: JSON.stringify({ status }),
    }), context());
    expect((await change("approved")).status).toBe(409);
    expect((await assignStatus("approved")).status).toBe(409);
    expect((await change("resolved")).status).toBe(409);
    expect((await assignStatus("new")).status).toBe(200);
  });
});
