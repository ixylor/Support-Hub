import { and, asc, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/server";
import { db, lockDb } from "@/lib/db/client";
import { mailboxConnections, ticketMessages, ticketSendAttempts, tickets, workflowRuns } from "@/lib/db/schema";
import { loadReplyRecipients } from "@/lib/mail/reply-recipients";
import { validateReplyRecipients } from "@/lib/mail/recipients";
import { ReplyDraftUnconfirmedError, ReplyPreparationError } from "@/lib/mail/transport";
import { getMailTransport } from "@/lib/mail/transports";
import { bindWebReplyThread, webReplySubject } from "@/lib/mail/web-reply";
import { normalizeEmailBody } from "@/lib/mail/format";
import { normalizeMailText } from "@/lib/mail/html-to-text";
import { MAX_REPLY_TEXT, replyDocumentHasText, replyDocumentToHtml, replyDocumentToText, validateReplyDocument } from "@/lib/mail/reply-document";
import { runAgent } from "@/lib/workflow/run-agent";
import { azureChatClient as chat } from "@/lib/ai/chat";
import { improveReply } from "@/lib/mail/improve-reply";
import { getTicketWithMessages, type TicketViewer } from "@/lib/tickets/queries";
import { splitQuotedContent } from "@/lib/tickets/quote-trim";
import { markWaitingForCustomer } from "@/lib/tickets/reply-status";

import { lockReplyDelivery, lockTicket, tryDraftLock } from "@/lib/tickets/locks";
import { supersedePendingApprovals } from "@/lib/workflow/approvals";
import { DRAFT_BUSY, getReplyBlockReason } from "@/lib/workflow/run-availability";
import { formatThread } from "@/lib/workflow/nodes/context";

const DRAFT_SCHEMA = {
  type: "object",
  properties: { body: { type: "string", minLength: 1 } },
  required: ["body"],
  additionalProperties: false,
};

interface ManualReplyDraft {
  body: string;
}

function draftBody(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const body = (value as Partial<ManualReplyDraft>).body;
  if (typeof body !== "string" || body.trim().length === 0) return null;
  return body;
}

function replySubject(subject: string): string {
  return /^re:/i.test(subject.trim()) ? subject : `Re: ${subject}`;
}

export async function GET(request: Request, { params }: { params: Promise<{ ticketId: string }> }) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
  const { ticketId } = await params;
  const ticket = await getTicketWithMessages(ticketId, {
    id: session.user.id, role: (session.user as { role: TicketViewer["role"] }).role,
  });
  if (!ticket) return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
  return NextResponse.json(await loadReplyRecipients(ticket));
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ ticketId: string }> }
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });

  const { ticketId } = await params;
  const viewer: TicketViewer = {
    id: session.user.id,
    role: (session.user as { role: "agent" | "admin" }).role,
  };
  const ticket = await getTicketWithMessages(ticketId, viewer);
  if (!ticket) return NextResponse.json({ error: "Ticket not found." }, { status: 404 });

  const input = (await request.json().catch(() => null)) as { action?: string; body?: unknown; document?: unknown; recipients?: unknown } | null;
  let tooLong = false;
  const document = input?.document === undefined ? null : validateReplyDocument(input.document, () => { tooLong = true; });
  if (input?.action === "improve") {
    if (tooLong || (document && replyDocumentToText(document).length > MAX_REPLY_TEXT)) {
      return NextResponse.json({ error: "Reply is too long." }, { status: 400 });
    }
    if (!document) return NextResponse.json({ error: "Invalid reply document." }, { status: 400 });
    if (!replyDocumentHasText(document)) return NextResponse.json({ error: "Type a reply first." }, { status: 400 });
    return improveReply(document, ticketId, viewer.id, request.signal, chat);
  }
  if (input?.document !== undefined && (!document || input.action === "draft")) {
    return NextResponse.json({ error: "Invalid reply document." }, { status: 400 });
  }
  if (input?.action === "draft") {
    return lockDb.transaction(async (tx) => {
      if (!await tryDraftLock(tx, ticketId)) {
        return NextResponse.json({ error: DRAFT_BUSY }, { status: 409 });
      }
      const blocked = await getReplyBlockReason(ticketId, tx);
      if (blocked) return NextResponse.json({ error: blocked }, { status: 409 });

      const thread = ticket.messages.filter((message) => message.delivery !== "drafted" && message.delivery !== "discarded");
      if (!thread.length) return NextResponse.json({ error: "Wait for a customer email first." }, { status: 409 });
      const messages = formatThread(thread.map((message) => ({
        direction: message.direction,
        body: message.direction === "inbound" ? splitQuotedContent(message.body).visible : message.body,
      })));
      const result = await runAgent<ManualReplyDraft>({
        key: "manual_writer",
        userPrompt: `Subject: ${ticket.subject}\n\nConversation:\n${messages}`,
        schemaName: "manual_reply_draft",
        schema: DRAFT_SCHEMA,
        ticketId,
        graphThreadId: `manual:${ticketId}`,
        chat,
      });
      const body = draftBody(result);
      if (!body) {
        return NextResponse.json({ error: "The draft agent returned no email body. Try drafting again." }, { status: 502 });
      }
      return NextResponse.json({ body: normalizeEmailBody(body) });
    }).catch(() => NextResponse.json({ error: "Could not prepare a reply draft. Try again." }, { status: 502 }));
  }

  if (input?.action !== undefined && input.action !== "send") {
    return NextResponse.json({ error: "Invalid reply action." }, { status: 400 });
  }

  const recipients = validateReplyRecipients(input?.recipients);
  if (!recipients) return NextResponse.json({ error: "Enter valid recipients and at least one To address." }, { status: 400 });

  const requestKey = request.headers.get("Idempotency-Key");
  if (!requestKey || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestKey)) {
    return NextResponse.json({ error: "A valid Idempotency-Key is required." }, { status: 400 });
  }

  const body = document ? replyDocumentToText(document) : typeof input?.body === "string" ? normalizeMailText(input.body) : "";
  if (!body || (document && !replyDocumentHasText(document))) return NextResponse.json({ error: "Write a reply before sending." }, { status: 400 });
  if (body.length > MAX_REPLY_TEXT) return NextResponse.json({ error: "Reply is too long." }, { status: 400 });
  const bodyHtml = document ? replyDocumentToHtml(document) : undefined;

  const uncertain = (error = "The mailbox did not confirm delivery. Check it before sending again.") =>
    NextResponse.json({ error, code: "delivery_uncertain" }, { status: 502 });
  return lockDb.transaction(async (deliveryLock) => {
    // Keep duplicate requests behind the first delivery so they can return its receipt.
    // The claim commits separately before contacting the mailbox.
    await lockReplyDelivery(deliveryLock, ticketId);
    const claim = await db.transaction(async (tx) => {
      const current = await lockTicket(tx, ticketId);
      if (!current) return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
      if (viewer.role !== "admin" && current.assignedToUserId !== viewer.id) {
        return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
      }

      const [previous] = await tx.select().from(ticketSendAttempts).where(and(
        eq(ticketSendAttempts.ticketId, ticketId), eq(ticketSendAttempts.idempotencyKey, requestKey),
      ));
      if (previous) {
        return previous.messageId && previous.delivery
          ? NextResponse.json({ ok: true, messageId: previous.messageId, delivery: previous.delivery })
          : uncertain(previous.errorText ?? undefined);
      }

      const blocked = await getReplyBlockReason(ticketId, tx);
      if (blocked) return NextResponse.json({ error: blocked }, { status: 409 });
      const [mailbox] = await tx.select({ address: mailboxConnections.mailboxAddress, provider: mailboxConnections.provider }).from(mailboxConnections)
        .where(eq(mailboxConnections.id, current.mailboxConnectionId));
      const transport = mailbox && await getMailTransport(current.mailboxConnectionId).catch(() => null);
      if (!transport) {
        return NextResponse.json({ error: "The mailbox is unavailable. Check its connection in Integrations." }, { status: 409 });
      }

      const thread = await tx.select({
        id: ticketMessages.id,
        direction: ticketMessages.direction,
        delivery: ticketMessages.delivery,
        providerMessageId: ticketMessages.providerMessageId,
        messageIdHeader: ticketMessages.messageIdHeader,
        recipients: ticketMessages.recipients,
      }).from(ticketMessages)
        .where(and(eq(ticketMessages.ticketId, ticketId), sql`${ticketMessages.delivery} IS DISTINCT FROM 'discarded'`))
        .orderBy(asc(ticketMessages.sentAt), asc(ticketMessages.id));
      const inbound = thread.findLast((message) => message.direction === "inbound");
      const web = current.source === "web";
      const syntheticInbound = web && inbound?.providerMessageId.startsWith("web-");
      const latestOutbound = thread.findLast((message) => message.direction === "outbound");
      if (syntheticInbound && latestOutbound && (latestOutbound.delivery === "drafted" || mailbox.provider === "microsoft")) {
        return NextResponse.json({ error: latestOutbound.delivery === "drafted"
          ? "Send or discard the existing draft in Outlook first."
          : "Wait for the customer to reply by email before sending another response." }, { status: 409 });
      }

      const superseded = await supersedePendingApprovals(ticketId, "answered manually", tx);
      if (inbound) {
        await tx.update(workflowRuns).set({ status: "completed", error: "answered manually", finishedAt: new Date() })
          .where(and(eq(workflowRuns.ticketId, ticketId), eq(workflowRuns.inboundMessageId, inbound.id), eq(workflowRuns.status, "failed")));
      }
      if (superseded && current.status === "pending_review") {
        await tx.update(tickets).set({ status: "escalated" }).where(eq(tickets.id, ticketId));
      }
      const [attempt] = await tx.insert(ticketSendAttempts).values({ ticketId, idempotencyKey: requestKey })
        .returning({ id: ticketSendAttempts.id });
      return { attempt, current, transport, mailbox, thread, inbound, superseded, web, syntheticInbound, latestOutbound };
    });
    if (claim instanceof NextResponse) return claim;

    const { attempt, current, transport, mailbox, thread, inbound, superseded, web, syntheticInbound, latestOutbound } = claim;
    const inReplyTo = (syntheticInbound ? latestOutbound : inbound)?.messageIdHeader ?? null;
    try {
      const sent = await transport.send({
        ...recipients,
        onReadyToSend: async (draft) => {
          const [recorded] = await db.update(ticketSendAttempts).set({ providerMessageId: draft.providerMessageId, messageIdHeader: draft.messageIdHeader })
            .where(eq(ticketSendAttempts.id, attempt.id)).returning({ id: ticketSendAttempts.id });
          if (!recorded) throw new ReplyPreparationError("The ticket is no longer available.");
        },
        subject: web ? webReplySubject(current.number, current.subject, thread.find(({ direction }) => direction === "outbound")?.recipients === null ? ticketId : undefined) : replySubject(current.subject),
        bodyText: body,
        ...(bodyHtml !== undefined && { bodyHtml }),
        ...(syntheticInbound && !latestOutbound ? { initialWebReply: true } : {}),
        threadId: current.providerThreadId,
        inReplyTo,
        references: thread.flatMap((message) => message.delivery !== "drafted" && message.messageIdHeader ? [message.messageIdHeader] : []),
      });

      const result = await db.transaction(async (tx) => {
        await bindWebReplyThread(tx, ticketId, sent.providerThreadId, sent.messageIdHeader);
        const [message] = await tx.insert(ticketMessages).values({
          ticketId,
          direction: "outbound",
          delivery: sent.delivery,
          sentVia: "support_hub",
          senderEmail: mailbox.address,
          recipients: { ...recipients, from: { address: mailbox.address }, replyTo: [] },
          body,
          bodyHtml,
          providerMessageId: sent.providerMessageId,
          messageIdHeader: sent.messageIdHeader,
          inReplyToHeader: inReplyTo,
        }).returning({ id: ticketMessages.id });
        await tx.update(ticketSendAttempts).set({
          status: sent.delivery, delivery: sent.delivery, messageId: message.id,
          providerMessageId: sent.providerMessageId, messageIdHeader: sent.messageIdHeader,
          completedAt: new Date(),
        }).where(eq(ticketSendAttempts.id, attempt.id));
        if (superseded && current.status === "pending_review") {
          if (sent.delivery === "drafted") {
            await tx.update(tickets).set({ status: "approved" }).where(eq(tickets.id, ticketId));
          } else {
            await markWaitingForCustomer(ticketId, tx);
          }
        }
        return { ok: true, messageId: message.id, delivery: sent.delivery };
      });
      return NextResponse.json(result);
    } catch (error) {
      if (error instanceof ReplyPreparationError) {
        await db.delete(ticketSendAttempts).where(eq(ticketSendAttempts.id, attempt.id));
        return NextResponse.json({ error: error.message }, { status: 502 });
      }
      // Keep ambiguous claims so the same compose operation cannot call the mailbox twice.
      const draftError = error instanceof ReplyDraftUnconfirmedError ? error.message : undefined;
      await db.update(ticketSendAttempts).set({
        status: "failed", errorText: draftError ?? "The mailbox did not confirm delivery.", completedAt: new Date(),
      }).where(eq(ticketSendAttempts.id, attempt.id));
      return uncertain(draftError);
    }
  }).catch(() => uncertain());
}
