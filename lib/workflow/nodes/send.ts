import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mailboxConnections, ticketMessages, ticketSendAttempts, tickets } from "@/lib/db/schema";
import { normalizeMailText } from "@/lib/mail/html-to-text";
import type { MailTransport, SentMessage } from "@/lib/mail/transport";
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

    const delivery = existingMessage && existingMessage.delivery !== "discarded" ? existingMessage.delivery ?? "sent" : null;
    return { sentMessageId: existingMessage?.id ?? null, delivery };
  }

  const edit = verdict.decision === "edit" && verdict.editedBody
    ? verdict.editedBodyHtml === undefined ? normalizeMailText(verdict.editedBody) : verdict.editedBody
    : "";
  const body = edit || state.outbound.body;
  const bodyHtml = edit ? verdict.editedBodyHtml : undefined;
  const [ticketThread] = await db
    .select({ mailboxConnectionId: tickets.mailboxConnectionId, providerThreadId: tickets.providerThreadId, source: tickets.source })
    .from(tickets)
    .where(eq(tickets.id, state.ticketId))
    .limit(1);

  // Thread onto the newest inbound message so the customer's mail client
  // keeps the conversation together.
  const references = state.thread
    .map((message) => message.messageIdHeader)
    .filter((header): header is string => header !== null);
  // Reply to the newest customer message, not merely the newest row. This
  // keeps the outbound message attached to the customer's email even when a
  // ticket contains an older support reply or is replayed after a retry.
  let inReplyTo: string | null = null;
  let replyToProviderMessageId: string | null = null;
  for (let index = state.thread.length - 1; index >= 0; index--) {
    if (state.thread[index].direction === "inbound") {
      inReplyTo = state.thread[index].messageIdHeader;
      replyToProviderMessageId = state.thread[index].providerMessageId ?? null;
      break;
    }
  }

  let sent: SentMessage;
  try {
    if (!ticketThread) throw new Error("The ticket's mailbox could not be resolved.");
    const web = ticketThread.source === "web";
    const initialWebReply = web && replyToProviderMessageId?.startsWith("web-") &&
      !state.thread.some((message) => message.direction === "outbound");
    const ticketTransport = transport ?? await getMailTransport(ticketThread.mailboxConnectionId);
    sent = await ticketTransport.send({
      to: state.requesterEmail,
      subject: web ? webReplySubject(state.ticketId, state.subject) : replySubject(state.subject),
      bodyText: body,
      ...(bodyHtml !== undefined && { bodyHtml }),
      threadId: ticketThread.providerThreadId,
      ...(initialWebReply ? { initialWebReply: true } : {}),
      replyToProviderMessageId,
      inReplyTo,
      references,
    });
  } catch (error) {
    const errorText = error instanceof Error ? error.message : String(error);
    // The claim row is left in place, not deleted or retried automatically
    // — a fresh attempt would need a fresh approval, and its unique
    // constraint on approval_id is exactly what stops this failure from
    // quietly turning into two customer emails if something retries the
    // same approval later. This row is the visible record of the failure.
    await db
      .update(ticketSendAttempts)
      .set({ status: "failed", errorText, completedAt: new Date() })
      .where(eq(ticketSendAttempts.id, claim.id));

    throw new SendFailedError(state.ticketId, errorText);
  }

  const [ticketRow] = await db
    .select({ mailboxAddress: mailboxConnections.mailboxAddress })
    .from(tickets)
    .innerJoin(mailboxConnections, eq(tickets.mailboxConnectionId, mailboxConnections.id))
    .where(eq(tickets.id, state.ticketId))
    .limit(1);

  if (!ticketRow) {
    // The send claim stays open so an accepted reply cannot be sent again.
    throw new TicketMailboxNotFoundError(state.ticketId);
  }

  return db.transaction(async (tx) => {
    await bindWebReplyThread(tx, state.ticketId, sent.providerThreadId, sent.messageIdHeader);
    const [row] = await tx.insert(ticketMessages).values({
      ticketId: state.ticketId,
      direction: "outbound",
      delivery: sent.delivery,
      sentVia: "support_hub",
      senderEmail: ticketRow.mailboxAddress,
      body,
      bodyHtml,
      providerMessageId: sent.providerMessageId,
      messageIdHeader: sent.messageIdHeader,
      inReplyToHeader: inReplyTo,
      approvalId: verdict.approvalId,
    }).returning({ id: ticketMessages.id });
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
