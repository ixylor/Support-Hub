import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mailboxConnections, ticketApprovals, ticketMessages, ticketSendAttempts, tickets } from "@/lib/db/schema";
import { normalizeMailText } from "@/lib/mail/html-to-text";
import { ReplyPreparationError, type MailTransport, type SentMessage } from "@/lib/mail/transport";
import { loadReplyRecipients } from "@/lib/mail/reply-recipients";
import { validateReplyRecipients, type ReplyRecipients } from "@/lib/mail/recipients";
import { getMailTransport } from "@/lib/mail/transports";
import { bindWebReplyThread, webReplySubject } from "@/lib/mail/web-reply";
import { markWaitingForCustomer } from "@/lib/tickets/reply-status";
import type { GateVerdict, WorkflowState } from "../state";

export class NoOutboundDraftError extends Error {
  constructor(ticketId: string) {
    super(`sendNode reached for ticket ${ticketId} with nothing to send.`);
    this.name = "NoOutboundDraftError";
  }
}

export class TicketMailboxNotFoundError extends Error {
  constructor(ticketId: string) {
    super(`Ticket ${ticketId} has no resolvable mailbox connection.`);
    this.name = "TicketMailboxNotFoundError";
  }
}

// Thrown after a send attempt is recorded as failed, so the caller (and,
// through it, the graph run) observes the failure rather than the run
// silently continuing as if the reply went out.
export class SendFailedError extends Error {
  constructor(ticketId: string, cause: string) {
    super(`Sending the reply for ticket ${ticketId} failed: ${cause}`);
    this.name = "SendFailedError";
  }
}

const SEND_ATTEMPT_APPROVAL_CONSTRAINT = "ticket_send_attempts_approval_id_unique";

// Same pattern as approvals.ts's isPendingPerThreadViolation: postgres.js
// flattens the driver error's fields onto `.cause`, and checking the
// constraint name (rather than the message text) is what keeps this from
// ever matching the wrong unique index by accident.
function isApprovalAlreadyClaimedViolation(error: unknown): boolean {
  const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
  if (!(cause instanceof Error)) return false;

  const pgError = cause as { code?: string; constraint_name?: string };
  return pgError.code === "23505" && pgError.constraint_name === SEND_ATTEMPT_APPROVAL_CONSTRAINT;
}

function replySubject(subject: string): string {
  return /^re:/i.test(subject.trim()) ? subject : `Re: ${subject}`;
}

export async function sendNode(
  state: WorkflowState,
  verdict: GateVerdict,
  transport?: MailTransport
): Promise<{ sentMessageId: string | null; delivery: SentMessage["delivery"] | null }> {
  if (!state.outbound) {
    throw new NoOutboundDraftError(state.ticketId);
  }

  // The claim. Inserted before the transport is ever called, with a unique
  // constraint on approval_id: a second attempt at the same approval loses
  // this insert instead of quietly proceeding, which is what makes a
  // duplicate customer email structurally impossible rather than merely
  // unlikely — a check-then-insert guard (the previous design) has a race
  // window between the check and the insert that this does not.
  let claim: { id: string };
  try {
    [claim] = await db
      .insert(ticketSendAttempts)
      .values({
        ticketId: state.ticketId,
        approvalId: verdict.approvalId,
        status: "sending",
      })
      .returning({ id: ticketSendAttempts.id });
  } catch (error) {
    if (!isApprovalAlreadyClaimedViolation(error)) throw error;

    // Someone already claimed this send — possibly mid-flight, possibly
    // finished. Either way this run has nothing left to do: calling the
    // transport now would risk the exact duplicate the claim exists to
    // prevent. If the earlier attempt finished successfully there is a
    // ticket_messages row to hand back; if it is still in flight or failed,
    // there is nothing to return.
    const [existingMessage] = await db
      .select({ id: ticketMessages.id, delivery: ticketMessages.delivery })
      .from(ticketMessages)
      .where(
        and(eq(ticketMessages.ticketId, state.ticketId), eq(ticketMessages.approvalId, verdict.approvalId))
      )
      .limit(1);

    if (!existingMessage) {
      const [attempt] = await db.select({ providerMessageId: ticketSendAttempts.providerMessageId }).from(ticketSendAttempts)
        .where(eq(ticketSendAttempts.approvalId, verdict.approvalId));
      if (attempt?.providerMessageId) {
        throw new SendFailedError(state.ticketId, "The mailbox did not confirm delivery. Check it before sending again.");
      }
    }
    const delivery = existingMessage && existingMessage.delivery !== "discarded" ? existingMessage.delivery ?? "sent" : null;
    return { sentMessageId: existingMessage?.id ?? null, delivery };
  }

  const edit = verdict.decision === "edit" && verdict.editedBody
    ? verdict.editedBodyHtml === undefined ? normalizeMailText(verdict.editedBody) : verdict.editedBody
    : "";
  const body = edit || state.outbound.body;
  const bodyHtml = edit ? verdict.editedBodyHtml : undefined;
  const [ticketThread] = await db.select({
    id: tickets.id, number: tickets.number, mailboxConnectionId: tickets.mailboxConnectionId,
    providerThreadId: tickets.providerThreadId, source: tickets.source, requesterEmail: tickets.requesterEmail,
    mailbox: { address: mailboxConnections.mailboxAddress, provider: mailboxConnections.provider },
  }).from(tickets).innerJoin(mailboxConnections, eq(tickets.mailboxConnectionId, mailboxConnections.id))
    .where(eq(tickets.id, state.ticketId));
  let recipients: ReplyRecipients;
  const thread = await db.select().from(ticketMessages).where(and(eq(ticketMessages.ticketId, state.ticketId),
    sql`${ticketMessages.delivery} IS DISTINCT FROM 'discarded'`))
    .orderBy(ticketMessages.sentAt, ticketMessages.id);
  const inbound = thread.findLast(({ direction }) => direction === "inbound");
  const firstOutbound = thread.find(({ direction }) => direction === "outbound");
  const latestOutbound = thread.findLast(({ direction }) => direction === "outbound");
  const syntheticInbound = inbound?.providerMessageId.startsWith("web-");
  const inReplyTo = (syntheticInbound ? latestOutbound : inbound)?.messageIdHeader ?? null;
  const references = thread.flatMap(({ messageIdHeader, delivery }) => messageIdHeader && delivery !== "drafted" ? [messageIdHeader] : []);

  let sent: SentMessage;
  try {
    if (!ticketThread) throw new TicketMailboxNotFoundError(state.ticketId);
    const web = ticketThread.source === "web";
    const initialWebReply = web && syntheticInbound && !latestOutbound;
    if (web && syntheticInbound && latestOutbound && (latestOutbound.delivery === "drafted" || ticketThread.mailbox.provider === "microsoft")) {
      throw new ReplyPreparationError("Wait for the customer to reply by email before sending another response.");
    }
    const [approval] = await db.select({ proposal: ticketApprovals.proposal }).from(ticketApprovals)
      .where(eq(ticketApprovals.id, verdict.approvalId));
    const saved = validateReplyRecipients((approval?.proposal as { recipients?: unknown } | undefined)?.recipients);
    let selection = saved ?? verdict.recipients;
    if (!selection) {
      const defaults = await loadReplyRecipients(ticketThread);
      // Nobody has seen this list, so an incomplete one must not be sent.
      if (defaults.unavailable) throw new ReplyPreparationError("Could not check who is on this email. Try again.");
      selection = defaults.recipients;
    }
    const valid = validateReplyRecipients(selection);
    if (!valid) throw new ReplyPreparationError("Enter valid recipients and at least one To address.");
    recipients = valid;
    if (!saved) {
      await db.update(ticketApprovals).set({
        proposal: sql`${ticketApprovals.proposal} || ${JSON.stringify({ recipients })}::jsonb`,
      }).where(eq(ticketApprovals.id, verdict.approvalId));
    }
    const ticketTransport = transport ?? await getMailTransport(ticketThread.mailboxConnectionId).catch((cause) => {
      throw new ReplyPreparationError("Could not access the mailbox. Try again.", { cause });
    });
    sent = await ticketTransport.send({
      ...recipients,
      onReadyToSend: async (draft) => {
        const [recorded] = await db.update(ticketSendAttempts).set({ providerMessageId: draft.providerMessageId, messageIdHeader: draft.messageIdHeader })
          .where(eq(ticketSendAttempts.id, claim.id)).returning({ id: ticketSendAttempts.id });
        if (!recorded) throw new ReplyPreparationError("The ticket is no longer available.");
      },
      subject: web ? webReplySubject(ticketThread.number, state.subject, firstOutbound?.recipients === null ? state.ticketId : undefined) : replySubject(state.subject),
      bodyText: body,
      ...(bodyHtml !== undefined && { bodyHtml }),
      threadId: ticketThread.providerThreadId,
      ...(initialWebReply ? { initialWebReply: true } : {}),
      inReplyTo,
      references,
    });
  } catch (error) {
    if (error instanceof ReplyPreparationError) {
      await db.delete(ticketSendAttempts).where(eq(ticketSendAttempts.id, claim.id));
      throw new SendFailedError(state.ticketId, error.message);
    }
    const errorText = error instanceof Error ? error.message : String(error);
    // The claim row is left in place, not deleted or retried automatically
    // — a fresh attempt would need a fresh approval, and its unique
    // constraint on approval_id is exactly what stops this failure from
    // quietly turning into two customer emails if something retries the
    // same approval later. This row is the visible record of the failure.
    await db
      .update(ticketSendAttempts)
      .set({ status: "failed", errorText, completedAt: new Date() })
      .where(and(eq(ticketSendAttempts.id, claim.id), eq(ticketSendAttempts.status, "sending")));

    throw new SendFailedError(state.ticketId, errorText);
  }

  return db.transaction(async (tx) => {
    await bindWebReplyThread(tx, state.ticketId, sent.providerThreadId, sent.messageIdHeader);
    const [inserted] = await tx.insert(ticketMessages).values({
      ticketId: state.ticketId,
      direction: "outbound",
      delivery: sent.delivery,
      sentVia: "support_hub",
      senderEmail: ticketThread.mailbox.address,
      recipients: { ...recipients, from: { address: ticketThread.mailbox.address }, replyTo: [] },
      body,
      bodyHtml,
      providerMessageId: sent.providerMessageId,
      messageIdHeader: sent.messageIdHeader,
      inReplyToHeader: inReplyTo,
      approvalId: verdict.approvalId,
    }).onConflictDoNothing({ target: ticketMessages.providerMessageId }).returning({ id: ticketMessages.id });
    const [synced] = inserted ? [] : await tx.select({ id: ticketMessages.id }).from(ticketMessages).where(and(
      eq(ticketMessages.ticketId, state.ticketId), eq(ticketMessages.providerMessageId, sent.providerMessageId),
    ));
    const row = inserted ?? synced;
    if (!row) throw new Error("The mailbox reply could not be linked to its ticket.");
    await tx.update(ticketSendAttempts).set({
      status: sent.delivery,
      delivery: sent.delivery,
      messageId: row.id,
      providerMessageId: sent.providerMessageId,
      messageIdHeader: sent.messageIdHeader,
      completedAt: new Date(),
    }).where(eq(ticketSendAttempts.id, claim.id));
    if (sent.delivery === "drafted") {
      await tx.update(tickets).set({ status: "approved" }).where(and(
        eq(tickets.id, state.ticketId), eq(tickets.status, "pending_review"),
      ));
    } else if (state.outbound?.kind === "question") {
      await markWaitingForCustomer(state.ticketId, tx);
    }
    return { sentMessageId: row.id, delivery: sent.delivery };
  });
}
