import { and, asc, between, desc, eq, isNull, like, lt, or, sql } from "drizzle-orm";
import { db, lockDb } from "@/lib/db/client";
import { mailboxConnections, ticketApprovals, ticketMessages, ticketSendAttempts, tickets } from "@/lib/db/schema";
import { comparableMailText, htmlToText, normalizeMailText } from "@/lib/mail/html-to-text";
import type { MailboxConnection } from "@/lib/mailbox/connection";
import { lockReplyDelivery, lockTicket } from "@/lib/tickets/locks";
import { splitQuotedContent } from "@/lib/tickets/quote-trim";
import { markWaitingForCustomer } from "@/lib/tickets/reply-status";
import { bindWebReplyThread } from "@/lib/mail/web-reply";
import { graphRecipients, isMissingDraft, listSentMessages, MICROSOFT_MESSAGE_LIMIT, type GraphSentMessage } from "./providers/microsoft-graph";

const HOUR_MS = 60 * 60 * 1000;
const REPLY_RECEIPT_WINDOW_MS = 5 * 60 * 1000;

function sentBody(message: GraphSentMessage) {
  const { uniqueBody } = message;
  const { contentType, content } = uniqueBody ?? message.body;
  const isHtml = contentType?.toLowerCase() === "html";
  const text = isHtml ? htmlToText(content, { stopAtQuotedHistory: !uniqueBody }) : normalizeMailText(content);
  return {
    body: uniqueBody ? text : splitQuotedContent(text, { showQuoteOnly: false }).visible,
    bodyHtml: uniqueBody && isHtml ? content : null,
  };
}

function sameMicrosoftMailbox(connection: MailboxConnection) {
  return and(
    eq(mailboxConnections.provider, "microsoft"),
    sql`lower(${mailboxConnections.mailboxAddress}) = lower(${connection.mailboxAddress})`,
  );
}

async function recordSentMessage(connection: MailboxConnection, message: GraphSentMessage): Promise<void> {
  const sentAt = new Date(message.sentDateTime);
  const messageIdHeader = message.internetMessageId ?? null;
  await lockDb.transaction(async (tx) => {
    const exactMessage = sql<boolean>`exists (select 1 from ${ticketMessages}
      where ${ticketMessages.ticketId} = ${tickets.id}
        and ${ticketMessages.direction} = 'outbound' and ${ticketMessages.providerMessageId} = ${message.id})`;
    const exactAttempt = sql<boolean>`exists (select 1 from ${ticketSendAttempts}
      where ${ticketSendAttempts.ticketId} = ${tickets.id}
        and ${ticketSendAttempts.providerMessageId} = ${message.id})`;
    const [thread] = await tx.select({ id: tickets.id, mailboxConnectionId: tickets.mailboxConnectionId })
      .from(tickets)
      .innerJoin(mailboxConnections, eq(mailboxConnections.id, tickets.mailboxConnectionId))
      .where(and(sameMicrosoftMailbox(connection), or(exactMessage, exactAttempt, eq(tickets.providerThreadId, message.conversationId))))
      .orderBy(desc(exactMessage), desc(exactAttempt), desc(sql`${tickets.mailboxConnectionId} = ${connection.id}`), desc(tickets.createdAt))
      .limit(1);
    if (!thread) return;

    await lockReplyDelivery(tx, thread.id);
    const ticket = await lockTicket(tx, thread.id);
    if (!ticket || ticket.mailboxConnectionId !== thread.mailboxConnectionId) return;

    const [existing] = await tx.select().from(ticketMessages).where(eq(ticketMessages.providerMessageId, message.id));
    const recipients = graphRecipients(message);
    const [attempt] = await tx.select().from(ticketSendAttempts).where(and(
      eq(ticketSendAttempts.ticketId, ticket.id), eq(ticketSendAttempts.providerMessageId, message.id),
    )).limit(1);
    if (!existing && !attempt && ticket.providerThreadId !== message.conversationId) return;
    if (existing && (existing.ticketId !== ticket.id || existing.direction !== "outbound")) return;
    if (existing?.delivery === "sent") {
      await tx.update(ticketMessages).set({ recipients, messageIdHeader: messageIdHeader ?? existing.messageIdHeader })
        .where(eq(ticketMessages.id, existing.id));
      if (attempt && messageIdHeader) {
        await tx.update(ticketSendAttempts).set({ messageIdHeader }).where(eq(ticketSendAttempts.id, attempt.id));
      }
      return;
    }
    const soleCustomer = message.toRecipients?.length === 1 && !message.ccRecipients?.length && !message.bccRecipients?.length &&
      recipients.to[0]?.address.toLowerCase() === ticket.requesterEmail.toLowerCase();
    const { body, bodyHtml } = sentBody(message);
    const comparison = comparableMailText(body);
    const outbound = and(eq(ticketMessages.ticketId, ticket.id), eq(ticketMessages.direction, "outbound"));
    let fromSupportHub: typeof ticketMessages.$inferSelect | undefined;
    // Older direct replies were recorded without an ID. Match a recent local receipt
    // only when the customer is the sole recipient and the text identifies one row.
    if (!existing && !attempt && soleCustomer) {
      const candidates = await tx.select().from(ticketMessages).where(and(
        outbound, eq(ticketMessages.delivery, "sent"), like(ticketMessages.providerMessageId, "graph-sent-%"),
        between(ticketMessages.sentAt, new Date(sentAt.getTime() - REPLY_RECEIPT_WINDOW_MS),
          new Date(sentAt.getTime() + REPLY_RECEIPT_WINDOW_MS)),
      ));
      const matches = candidates.filter((candidate) => comparableMailText(candidate.body) === comparison);
      if (matches.length === 1) fromSupportHub = matches[0];
    }

    let draft = existing;
    if (!draft && !fromSupportHub && !attempt && soleCustomer) {
      const candidates = await tx.select().from(ticketMessages).where(and(
        outbound, eq(ticketMessages.delivery, "drafted"), lt(ticketMessages.sentAt, sentAt),
      )).limit(2);
      // Only pre-immutable-ID drafts need the conversation/time fallback.
      if (candidates.length === 1 && candidates[0].sentVia === null) [draft] = candidates;
    }

    const providerMessageId = message.id;
    const prior = draft ?? fromSupportHub;
    if (!prior) {
      if (attempt) await bindWebReplyThread(tx, ticket.id, message.conversationId, messageIdHeader);
      const [row] = await tx.insert(ticketMessages).values({
        ticketId: ticket.id, direction: "outbound", delivery: "sent", sentVia: attempt ? "support_hub" : "outlook",
        senderEmail: recipients.from?.address ?? connection.mailboxAddress, senderName: recipients.from?.name,
        recipients, body, bodyHtml, sentAt, providerMessageId, messageIdHeader, approvalId: attempt?.approvalId,
      }).onConflictDoNothing({ target: ticketMessages.providerMessageId }).returning({ id: ticketMessages.id });
      if (attempt && row) {
        await tx.update(ticketSendAttempts).set({
          status: "sent", delivery: "sent", messageId: row.id, messageIdHeader, completedAt: sentAt, errorText: null,
        }).where(eq(ticketSendAttempts.id, attempt.id));
        const [approval] = attempt.approvalId ? await tx.select({ proposal: ticketApprovals.proposal })
          .from(ticketApprovals).where(eq(ticketApprovals.id, attempt.approvalId)) : [];
        if (ticket.status !== "resolved" && ticket.status !== "triaged_out" &&
          (!attempt.approvalId || (approval?.proposal as { kind?: unknown } | undefined)?.kind === "question")) {
          await markWaitingForCustomer(ticket.id, tx);
        }
      }
      return;
    }

    const original = draft && comparableMailText(draft.body) !== comparison ? draft.body : undefined;
    await tx.update(ticketMessages).set({
      delivery: "sent", sentVia: draft ? "outlook" : "support_hub", sentAt, providerMessageId, messageIdHeader, recipients,
      ...(draft && bodyHtml !== null ? { bodyHtml } : {}),
      ...(original !== undefined ? { body, draftBody: original } : {}),
    }).where(eq(ticketMessages.id, prior.id));
    await tx.update(ticketSendAttempts).set({
      status: "sent", delivery: "sent", messageId: prior.id, providerMessageId, messageIdHeader, completedAt: sentAt,
    }).where(and(
      eq(ticketSendAttempts.ticketId, ticket.id),
      eq(ticketSendAttempts.status, draft ? "drafted" : "sent"),
      or(eq(ticketSendAttempts.messageId, prior.id), eq(ticketSendAttempts.providerMessageId, prior.providerMessageId)),
    ));

    if (draft && ticket.status === "approved") {
      const [approval] = draft.approvalId ? await tx.select({
        proposal: ticketApprovals.proposal,
      }).from(ticketApprovals).where(and(
        eq(ticketApprovals.id, draft.approvalId), eq(ticketApprovals.ticketId, ticket.id),
        eq(ticketApprovals.kind, "send_email"),
      )) : [];
      // Workflow answers require a separate close decision. Questions and
      // manual replies that cleared review move to waiting once they leave Outlook.
      if (!draft.approvalId || (approval?.proposal as { kind?: unknown } | undefined)?.kind === "question") {
        await markWaitingForCustomer(ticket.id, tx, "approved");
      }
    }
  });
}

async function checkDiscardedDrafts(connection: MailboxConnection, token: string, signal?: AbortSignal) {
  const drafts = await db.select({
    id: ticketMessages.id, providerMessageId: ticketMessages.providerMessageId,
  }).from(ticketMessages)
    .innerJoin(tickets, eq(tickets.id, ticketMessages.ticketId))
    .innerJoin(mailboxConnections, eq(mailboxConnections.id, tickets.mailboxConnectionId))
    .where(and(
      sameMicrosoftMailbox(connection), eq(ticketMessages.direction, "outbound"),
      eq(ticketMessages.delivery, "drafted"), lt(ticketMessages.sentAt, new Date(Date.now() - HOUR_MS)),
    ))
    .orderBy(asc(ticketMessages.sentAt), asc(ticketMessages.id))
    .limit(20);
  for (const draft of drafts) {
    signal?.throwIfAborted();
    if (await isMissingDraft(token, connection.mailboxAddress, draft.providerMessageId, signal)) {
      await db.update(ticketMessages).set({ delivery: "discarded" }).where(and(
        eq(ticketMessages.id, draft.id), eq(ticketMessages.delivery, "drafted"),
      ));
    }
  }
}

export async function syncOutlookSent(connection: MailboxConnection, token: string, signal?: AbortSignal) {
  const start = connection.sentSyncCursor ?? connection.createdAt.toISOString();
  let cursor = start;
  let failure: unknown;
  const failedThreads = new Set<string>();
  let count = 0;
  try {
    for await (const item of listSentMessages(token, start, connection.mailboxAddress, signal)) {
      count += 1;
      if (failedThreads.has(item.message.conversationId)) continue;
      try {
        await recordSentMessage(connection, item.message);
        if (!failure) cursor = item.cursor;
      } catch (error) {
        failedThreads.add(item.message.conversationId);
        failure ??= new Error("Failed to sync sent message " + item.message.id, { cause: error });
      }
    }
  } catch (error) {
    failure ??= error;
  }

  if (cursor !== start) {
    await db.update(mailboxConnections).set({ sentSyncCursor: cursor }).where(and(
      eq(mailboxConnections.id, connection.id), eq(mailboxConnections.status, "active"),
      connection.sentSyncCursor === null
        ? isNull(mailboxConnections.sentSyncCursor)
        : eq(mailboxConnections.sentSyncCursor, connection.sentSyncCursor),
    ));
  }
  if (failure) throw failure;
  // Wait until Sent Items is caught up before treating a missing draft as discarded.
  if (count < MICROSOFT_MESSAGE_LIMIT) await checkDiscardedDrafts(connection, token, signal);
}
