import { parseTicketNumber } from "@/lib/tickets/reference";
import { and, eq, sql } from "drizzle-orm";
import { db, lockDb } from "@/lib/db/client";
import {
  attachments,
  deletedGoogleThreads,
  mailboxConnections,
  ticketMessages,
  tickets,
} from "@/lib/db/schema";
import { claimWorkflowRun } from "@/lib/workflow/claim-run";
import { getActiveRun, getLatestInbound } from "@/lib/workflow/run-availability";
import { lockReplyDelivery, lockTicket } from "@/lib/tickets/locks";
import { supersedePendingApprovals } from "@/lib/workflow/approvals";
import type { ProviderMessage } from "./provider";

const REOPENABLE_STATUSES = ["resolved", "waiting_on_customer", "triaged_out"] as const;

export async function ingestMessage(
  mailboxConnectionId: string,
  message: ProviderMessage
): Promise<boolean> {
  const [existingMessage] = await db
    .select({ id: ticketMessages.id })
    .from(ticketMessages)
    .where(eq(ticketMessages.providerMessageId, message.providerMessageId))
    .limit(1);
  if (existingMessage) {
    return false;
  }

  const [connection] = await db
    .select({ provider: mailboxConnections.provider, mailboxAddress: mailboxConnections.mailboxAddress })
    .from(mailboxConnections)
    .where(eq(mailboxConnections.id, mailboxConnectionId))
    .limit(1);
  if (connection?.provider === "google") {
    const [deletedThread] = await db
      .select({ id: deletedGoogleThreads.id })
      .from(deletedGoogleThreads)
      .where(
        and(
          eq(deletedGoogleThreads.mailboxAddress, connection.mailboxAddress.trim().toLowerCase()),
          eq(deletedGoogleThreads.providerThreadId, message.providerThreadId)
        )
      )
      .limit(1);
    if (deletedThread) return false;
  }

  const ingested = await lockDb.transaction(async (tx) => {
    const [currentConnection] = await tx
      .select({ provider: mailboxConnections.provider, mailboxAddress: mailboxConnections.mailboxAddress })
      .from(mailboxConnections)
      .where(eq(mailboxConnections.id, mailboxConnectionId))
      .limit(1);

    if (currentConnection?.provider === "google") {
      // Serialize ingestion against deletion for this mailbox/thread. This
      // closes the race where polling read "not deleted" just before an admin
      // committed the tombstone.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${currentConnection.mailboxAddress.trim().toLowerCase()}), hashtext(${message.providerThreadId}))`
      );
    }

    // Recheck inside the write transaction in case deletion raced with this
    // poll after the early return above.
    if (currentConnection?.provider === "google") {
      const [deletedThread] = await tx
        .select({ id: deletedGoogleThreads.id })
        .from(deletedGoogleThreads)
        .where(
          and(
            eq(deletedGoogleThreads.mailboxAddress, currentConnection.mailboxAddress.trim().toLowerCase()),
            eq(deletedGoogleThreads.providerThreadId, message.providerThreadId)
          )
        )
        .limit(1);
      if (deletedThread) return null;
    }

    // Gmail can expose a different native thread id for a message that still
    // belongs to an existing RFC email conversation. Follow its parent ids so
    // the reply stays on the ticket that already contains that message.
    let existingTicket: { id: string; status: (typeof tickets.status.enumValues)[number] } | undefined;
    const parentMessageIds = [
      message.inReplyToHeader,
      ...(message.referencesHeader?.split(/\s+/).reverse() ?? []),
    ].filter((value): value is string => Boolean(value));

    for (const parentMessageId of parentMessageIds) {
      const [relatedTicket] = await tx
        .select({ id: tickets.id, status: tickets.status })
        .from(ticketMessages)
        .innerJoin(tickets, eq(ticketMessages.ticketId, tickets.id))
        .where(
          and(
            eq(ticketMessages.messageIdHeader, parentMessageId),
            eq(tickets.mailboxConnectionId, mailboxConnectionId)
          )
        )
        .limit(1);

      if (relatedTicket) {
        existingTicket = relatedTicket;
        break;
      }

      // A thread may predate the current connection to this mailbox.
      if (currentConnection) {
        const [historicalTicket] = await tx
          .select({ id: tickets.id, status: tickets.status })
          .from(ticketMessages)
          .innerJoin(tickets, eq(ticketMessages.ticketId, tickets.id))
          .innerJoin(mailboxConnections, eq(tickets.mailboxConnectionId, mailboxConnections.id))
          .where(
            and(
              eq(ticketMessages.messageIdHeader, parentMessageId),
              eq(mailboxConnections.provider, currentConnection.provider),
              sql`lower(${mailboxConnections.mailboxAddress}) = lower(${currentConnection.mailboxAddress})`
            )
          )
          .limit(1);

        if (historicalTicket) {
          existingTicket = historicalTicket;
          break;
        }
      }
    }

    if (!existingTicket) {
      [existingTicket] = await tx
        .select({ id: tickets.id, status: tickets.status })
        .from(tickets)
        .where(
          and(
            eq(tickets.mailboxConnectionId, mailboxConnectionId),
            eq(tickets.providerThreadId, message.providerThreadId)
          )
        )
        .limit(1);
    }

    if (!existingTicket && currentConnection) {
      [existingTicket] = await tx
        .select({ id: tickets.id, status: tickets.status })
        .from(tickets)
        .innerJoin(mailboxConnections, eq(tickets.mailboxConnectionId, mailboxConnections.id))
        .where(
          and(
            eq(mailboxConnections.provider, currentConnection.provider),
            sql`lower(${mailboxConnections.mailboxAddress}) = lower(${currentConnection.mailboxAddress})`,
            eq(tickets.providerThreadId, message.providerThreadId)
          )
        )
        .limit(1);
    }

    if (!existingTicket && currentConnection) {
      const reference = /\[(IMD-\d+|#[0-9a-f]{8})\]\s*$/i.exec(message.subject)?.[1];
      const number = reference?.startsWith("#") ? null : parseTicketNumber(reference ?? "");
      if (reference && (number || reference.startsWith("#"))) {
        const matches = await tx.select({ id: tickets.id, status: tickets.status }).from(tickets)
          .innerJoin(mailboxConnections, eq(tickets.mailboxConnectionId, mailboxConnections.id))
          .where(and(
            eq(tickets.source, "web"),
            eq(mailboxConnections.provider, currentConnection.provider),
            sql`lower(${mailboxConnections.mailboxAddress}) = lower(${currentConnection.mailboxAddress})`,
            sql`lower(${tickets.requesterEmail}) = lower(${message.senderEmail})`,
            number ? eq(tickets.number, number) : sql`left(${tickets.id}::text, 8) = ${reference.slice(1).toLowerCase()}`,
          )).limit(2);
        if (matches.length === 1) [existingTicket] = matches;
      }
    }

    let ticketId: string;
    let isReply = Boolean(existingTicket);
    if (existingTicket) {
      ticketId = existingTicket.id;

    } else {
      const [created] = await tx
        .insert(tickets)
        .values({
          subject: message.subject,
          requesterEmail: message.senderEmail,
          status: "new",
          mailboxConnectionId,
          providerThreadId: message.providerThreadId,
        })
        .onConflictDoNothing({ target: [tickets.mailboxConnectionId, tickets.providerThreadId] })
        .returning({ id: tickets.id });

      if (created) {
        ticketId = created.id;
      } else {
        // Another poll cycle won the race and created the ticket for this
        // thread first — pick it up rather than treating the conflict as an error.
        const [winner] = await tx
          .select({ id: tickets.id })
          .from(tickets)
          .where(
            and(
              eq(tickets.mailboxConnectionId, mailboxConnectionId),
              eq(tickets.providerThreadId, message.providerThreadId)
            )
          )
          .limit(1);
        if (!winner) {
          throw new Error(
            `Ticket vanished between insert conflict and re-read: mailboxConnectionId=${mailboxConnectionId}, providerThreadId=${message.providerThreadId}`
          );
        }
        ticketId = winner.id;
        isReply = true;
      }
    }

    await lockReplyDelivery(tx, ticketId);
    const ticket = await lockTicket(tx, ticketId);
    if (!ticket) return null;

    // The inbox checkpoint can replay its boundary timestamp during the
    // switch to immutable IDs. Keep the already stored ID for that email.
    if (currentConnection?.provider === "microsoft" && message.messageIdHeader) {
      const [duplicate] = await tx.select({ id: ticketMessages.id }).from(ticketMessages).where(and(
        eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.direction, "inbound"),
        eq(ticketMessages.messageIdHeader, message.messageIdHeader), eq(ticketMessages.sentAt, message.sentAt),
      )).limit(1);
      if (duplicate) return null;
    }

    const [insertedMessage] = await tx
      .insert(ticketMessages)
      .values({
        ticketId,
        direction: "inbound",
        senderEmail: message.senderEmail,
        senderName: message.recipients?.from?.name,
        recipients: message.recipients,
        body: message.bodyText,
        bodyHtml: message.bodyHtml ?? null,
        providerMessageId: message.providerMessageId,
        messageIdHeader: message.messageIdHeader ?? null,
        inReplyToHeader: message.inReplyToHeader ?? null,
        sentAt: message.sentAt,
      })
      .onConflictDoNothing({ target: ticketMessages.providerMessageId })
      .returning({ id: ticketMessages.id });

    if (!insertedMessage) {
      return null;
    }

    if (message.attachments.length > 0) {
      await tx.insert(attachments).values(
        message.attachments.map((attachment) => ({
          ticketMessageId: insertedMessage.id,
          filename: attachment.filename,
          providerAttachmentId: attachment.id,
          contentType: attachment.contentType,
          sizeBytes: attachment.sizeBytes ?? 0,
        }))
      );
    }

    if (insertedMessage.id === (await getLatestInbound(ticketId, tx))?.id) {
      const active = await getActiveRun(ticketId, tx);
      if (isReply && (!active || active.status === "waiting_review")) {
        const retired = await supersedePendingApprovals(ticketId, "customer replied", tx);
        if (retired || REOPENABLE_STATUSES.some((status) => status === ticket.status)) {
          await tx.update(tickets).set({ status: "new" }).where(eq(tickets.id, ticketId));
        }
      }
      await claimWorkflowRun(ticketId, isReply ? "customer_reply" : "new_ticket", tx);
    }
    return true;
  });

  return Boolean(ingested);
}
