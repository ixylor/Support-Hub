import type { MessageRecipients } from "@/lib/mail/recipients";
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db/client";
import { attachments, mailboxConnections, ticketApprovals, ticketAssignments, ticketMessages, tickets } from "@/lib/db/schema";
import { user } from "@/lib/auth/schema";
import type { MailboxBadgeMailbox } from "@/lib/mailbox/types";

// Who is asking. Every query that can reach ticket content takes one of
// these rather than trusting the caller to have filtered already: an admin
// sees every ticket, an agent sees only the tickets assigned to them.
export type TicketViewer = {
  id: string;
  role: "agent" | "admin";
};

export type TicketAssignee = {
  id: string;
  name: string;
};

export type TicketPriority = (typeof tickets.priority.enumValues)[number];

export type TicketListItem = {
  id: string;
  number: number;
  subject: string;
  requesterEmail: string;
  status: (typeof tickets.status.enumValues)[number];
  priority: TicketPriority | null;
  category: (typeof tickets.category.enumValues)[number] | null;
  assignee: TicketAssignee | null;
  lastMessageAt: Date;
  messageCount: number;
  lastPolledAt?: Date | null;
  senderName?: string | null;
  preview?: string | null;
  customerNotIncluded?: boolean | null;
  approvalKind?: (typeof ticketApprovals.$inferSelect)["kind"] | null;
  mailbox: MailboxBadgeMailbox;
  source: (typeof tickets.$inferSelect)["source"];
  mailboxProvider: (typeof mailboxConnections.$inferSelect)["provider"];
};

export type TicketAttachment = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
};

export type TicketMessageWithAttachments = {
  id: string;
  direction: (typeof ticketMessages.direction.enumValues)[number];
  delivery: (typeof ticketMessages.$inferSelect)["delivery"];
  sentVia: (typeof ticketMessages.$inferSelect)["sentVia"];
  approvalId?: string | null;
  senderEmail: string;
  senderName: string | null;
  recipients?: MessageRecipients | null;
  providerMessageId?: string;
  isWebSubmission: boolean;
  body: string;
  draftBody: string | null;
  bodyHtml: string | null;
  sentAt: Date;
  attachments: TicketAttachment[];
};

export type TicketWithMessages = {
  id: string;
  number: number;
  mailboxConnectionId: string;
  source: TicketListItem["source"];
  mailboxProvider: TicketListItem["mailboxProvider"];
  createdAt: Date;
  mailbox: MailboxBadgeMailbox;
  subject: string;
  requesterEmail: string;
  status: (typeof tickets.status.enumValues)[number];
  priority: TicketPriority | null;
  category: (typeof tickets.category.enumValues)[number] | null;
  assignee: TicketAssignee | null;
  messages: TicketMessageWithAttachments[];
};

export type TicketAssignmentEntry = {
  id: string;
  assignee: TicketAssignee | null;
  assignedBy: TicketAssignee;
  priority: TicketPriority | null;
  remark: string | null;
  createdAt: Date;
};

// Which tickets a viewer may see at all. Admins get no filter; everyone
// else is pinned to their own assignments.
export function visibilityFilter(viewer: TicketViewer): SQL | undefined {
  return viewer.role === "admin" ? undefined : eq(tickets.assignedToUserId, viewer.id);
}

// The list can be narrowed further in the UI. This is a view preference
// layered on top of the visibility rule above, never a widening of it.
export type TicketListFilter = "all" | "mine" | "unassigned" | "needs_review";

export async function listInboxFolderCounts(viewer: TicketViewer) {
  return db.select({ status: tickets.status, total: sql<number>`count(*)::int` })
    .from(tickets)
    .where(and(visibilityFilter(viewer), viewer.role === "admin" ? undefined : ne(tickets.status, "triaged_out")))
    .groupBy(tickets.status);
}

export function listInboxMailboxes() {
  return db.select({ id: mailboxConnections.id, address: mailboxConnections.mailboxAddress, lastPolledAt: mailboxConnections.lastPolledAt })
    .from(mailboxConnections);
}

function listFilter(filter: TicketListFilter, viewer: TicketViewer): SQL | undefined {
  if (filter === "needs_review") {
    return eq(tickets.status, "pending_review");
  }
  if (filter === "mine") {
    return eq(tickets.assignedToUserId, viewer.id);
  }
  if (filter === "unassigned") {
    return isNull(tickets.assignedToUserId);
  }
  return undefined;
}

// One grouped query rather than a per-ticket loop: aggregates message count
// and last activity alongside the ticket columns.
export async function listTickets(
  viewer: TicketViewer,
  filter: TicketListFilter = "all",
  options: { showTriagedOut?: boolean; mailboxConnectionId?: string; includeInboxPreview?: boolean } = {}
): Promise<TicketListItem[]> {
  const conditions = [
    visibilityFilter(viewer),
    listFilter(filter, viewer),
    options.showTriagedOut ? undefined : ne(tickets.status, "triaged_out"),
    options.mailboxConnectionId ? eq(tickets.mailboxConnectionId, options.mailboxConnectionId) : undefined,
  ].filter((condition): condition is SQL => condition !== undefined);

  const pending = db.selectDistinctOn([ticketApprovals.ticketId], { ticketId: ticketApprovals.ticketId, kind: ticketApprovals.kind })
    .from(ticketApprovals)
    .where(eq(ticketApprovals.status, "pending"))
    .orderBy(ticketApprovals.ticketId, desc(ticketApprovals.createdAt))
    .as("pending_ticket_approval");
  const base = db
    .select({
      id: tickets.id,
      number: tickets.number,
      subject: tickets.subject,
      requesterEmail: tickets.requesterEmail,
      status: tickets.status,
      priority: tickets.priority,
      category: tickets.category,
      mailboxId: mailboxConnections.id,
      mailboxAddress: mailboxConnections.mailboxAddress,
      mailboxAuthMode: mailboxConnections.authMode,
      mailboxDelegatedVia: mailboxConnections.delegatedVia,
      mailboxSendMode: mailboxConnections.sendMode,
      mailboxStatus: mailboxConnections.status,
      source: tickets.source,
      mailboxProvider: mailboxConnections.provider,
      assigneeId: user.id,
      assigneeName: user.name,
      // A ticket with no messages has no max(sentAt) to fall back on, so use
      // its own createdAt instead of rendering a blank date in the UI.
      lastMessageAt: sql<Date>`coalesce(max(${ticketMessages.sentAt}), ${tickets.createdAt})`.mapWith(
        (value: string) => new Date(value)
      ),
      ...(options.includeInboxPreview ? {
        lastPolledAt: mailboxConnections.lastPolledAt,
        senderName: sql<string | null>`(array_agg(${ticketMessages.senderName}
          order by ${ticketMessages.sentAt}, ${ticketMessages.id})
          filter (where ${ticketMessages.direction} = 'inbound'))[1]`,
        preview: sql<string | null>`(array_agg(left(${ticketMessages.body}, 240)
          order by ${ticketMessages.sentAt} desc, ${ticketMessages.id} desc)
          filter (where ${ticketMessages.direction} = 'inbound'))[1]`,
        customerNotIncluded: sql<boolean | null>`(array_agg(
          case when ${ticketMessages.direction} = 'outbound'
            and coalesce(${ticketMessages.delivery}, 'sent') = 'sent'
            and ${ticketMessages.recipients} is not null
          then not exists (
            select 1 from jsonb_array_elements(
              coalesce(${ticketMessages.recipients}->'to', '[]'::jsonb) ||
              coalesce(${ticketMessages.recipients}->'cc', '[]'::jsonb)
            ) as recipient(person)
            where lower(person->>'address') = lower(${tickets.requesterEmail})
          ) else false end
          order by ${ticketMessages.sentAt} desc, ${ticketMessages.id} desc
        ))[1]`,
        approvalKind: pending.kind,
      } : {}),
      messageCount: sql<number>`count(${ticketMessages.id})::int`,
    })
    .from(tickets)
    .innerJoin(mailboxConnections, eq(mailboxConnections.id, tickets.mailboxConnectionId))
    .leftJoin(ticketMessages, eq(ticketMessages.ticketId, tickets.id))
    .leftJoin(user, eq(user.id, tickets.assignedToUserId))
    .$dynamic();
  const query = options.includeInboxPreview ? base.leftJoin(pending, eq(pending.ticketId, tickets.id)) : base;
  const rows = await query
    .where(conditions.length ? and(...conditions) : undefined)
    .groupBy(
      tickets.id,
      tickets.subject,
      tickets.requesterEmail,
      tickets.status,
      tickets.priority,
      mailboxConnections.id,
      mailboxConnections.mailboxAddress,
      mailboxConnections.authMode,
      mailboxConnections.delegatedVia,
      mailboxConnections.sendMode,
      mailboxConnections.status,
      mailboxConnections.lastPolledAt,
      tickets.createdAt,
      user.id,
      user.name,
      ...(options.includeInboxPreview ? [pending.kind] : []),
    )
    .orderBy(desc(sql`coalesce(max(${ticketMessages.sentAt}), ${tickets.createdAt})`));

  return rows.map(({ assigneeId, assigneeName, mailboxId, mailboxAddress, mailboxAuthMode, mailboxDelegatedVia, mailboxSendMode, mailboxStatus, ...row }) => ({
    ...row,
    assignee: assigneeId && assigneeName ? { id: assigneeId, name: assigneeName } : null,
    mailbox: { id: mailboxId, address: mailboxAddress, authMode: mailboxAuthMode, delegatedVia: mailboxDelegatedVia, sendMode: mailboxSendMode, status: mailboxStatus },
  }));
}

export async function findVisibleTicketNumber(number: number, viewer: TicketViewer) {
  const [ticket] = await db.select({ id: tickets.id }).from(tickets)
    .where(and(eq(tickets.number, number), visibilityFilter(viewer)));
  return ticket ?? null;
}

export async function getTicketWithMessages(
  ticketId: string,
  viewer: TicketViewer
): Promise<TicketWithMessages | null> {
  const conditions = [eq(tickets.id, ticketId), visibilityFilter(viewer)].filter(
    (condition): condition is SQL => condition !== undefined
  );

  const [ticket] = await db
    .select({
      id: tickets.id,
      number: tickets.number,
      mailboxConnectionId: tickets.mailboxConnectionId,
      source: tickets.source,
      mailboxProvider: mailboxConnections.provider,
      createdAt: tickets.createdAt,
      mailboxId: mailboxConnections.id,
      mailboxAddress: mailboxConnections.mailboxAddress,
      mailboxAuthMode: mailboxConnections.authMode,
      mailboxDelegatedVia: mailboxConnections.delegatedVia,
      mailboxSendMode: mailboxConnections.sendMode,
      mailboxStatus: mailboxConnections.status,
      subject: tickets.subject,
      requesterEmail: tickets.requesterEmail,
      status: tickets.status,
      priority: tickets.priority,
      category: tickets.category,
      assigneeId: user.id,
      assigneeName: user.name,
    })
    .from(tickets)
    .innerJoin(mailboxConnections, eq(mailboxConnections.id, tickets.mailboxConnectionId))
    .leftJoin(user, eq(user.id, tickets.assignedToUserId))
    .where(and(...conditions));

  if (!ticket) {
    return null;
  }

  const messages = await db
    .select()
    .from(ticketMessages)
    .where(eq(ticketMessages.ticketId, ticketId))
    .orderBy(asc(ticketMessages.sentAt), asc(ticketMessages.id));

  const messageIds = messages.map((message) => message.id);
  const attachmentRows = messageIds.length
    ? await db
        .select({
          id: attachments.id,
          filename: attachments.filename,
          contentType: attachments.contentType,
          sizeBytes: attachments.sizeBytes,
          ticketMessageId: attachments.ticketMessageId,
        })
        .from(attachments)
        .where(inArray(attachments.ticketMessageId, messageIds))
    : [];

  const attachmentsByMessageId = new Map<string, TicketAttachment[]>();
  for (const attachment of attachmentRows) {
    const list = attachmentsByMessageId.get(attachment.ticketMessageId) ?? [];
    list.push({
      id: attachment.id,
      filename: attachment.filename,
      contentType: attachment.contentType,
      sizeBytes: attachment.sizeBytes,
    });
    attachmentsByMessageId.set(attachment.ticketMessageId, list);
  }

  return {
    id: ticket.id,
    number: ticket.number,
    mailboxConnectionId: ticket.mailboxConnectionId,
    source: ticket.source,
    mailboxProvider: ticket.mailboxProvider,
    createdAt: ticket.createdAt,
    mailbox: { id: ticket.mailboxId, address: ticket.mailboxAddress, authMode: ticket.mailboxAuthMode, delegatedVia: ticket.mailboxDelegatedVia, sendMode: ticket.mailboxSendMode, status: ticket.mailboxStatus },
    subject: ticket.subject,
    requesterEmail: ticket.requesterEmail,
    status: ticket.status,
    priority: ticket.priority,
    category: ticket.category,
    assignee:
      ticket.assigneeId && ticket.assigneeName
        ? { id: ticket.assigneeId, name: ticket.assigneeName }
        : null,
    messages: messages.map((message) => ({
      id: message.id,
      direction: message.direction,
      delivery: message.delivery,
      sentVia: message.sentVia,
      approvalId: message.approvalId,
      senderEmail: message.senderEmail,
      senderName: message.senderName,
      recipients: message.recipients,
      providerMessageId: message.providerMessageId,
      isWebSubmission: ticket.source === "web" && message.direction === "inbound" && message.providerMessageId.startsWith("web-"),
      body: message.body,
      draftBody: message.draftBody,
      bodyHtml: message.bodyHtml,
      sentAt: message.sentAt,
      attachments: attachmentsByMessageId.get(message.id) ?? [],
    })),
  };
}

// Callers reach this only after getTicketWithMessages has already cleared
// the viewer for this ticket, so it takes no viewer of its own.
export async function listTicketAssignments(ticketId: string): Promise<TicketAssignmentEntry[]> {
  // Two joins onto `user` for two different roles in the same row, so each
  // needs its own alias.
  const assignee = alias(user, "assignee");
  const assigner = alias(user, "assigner");

  const rows = await db
    .select({
      id: ticketAssignments.id,
      assigneeId: assignee.id,
      assigneeName: assignee.name,
      assignedById: assigner.id,
      assignedByName: assigner.name,
      priority: ticketAssignments.priority,
      remark: ticketAssignments.remark,
      createdAt: ticketAssignments.createdAt,
    })
    .from(ticketAssignments)
    .leftJoin(assignee, eq(assignee.id, ticketAssignments.assignedToUserId))
    .innerJoin(assigner, eq(assigner.id, ticketAssignments.assignedByUserId))
    .where(eq(ticketAssignments.ticketId, ticketId))
    .orderBy(desc(ticketAssignments.createdAt));

  return rows.map((row) => ({
    id: row.id,
    assignee:
      row.assigneeId && row.assigneeName ? { id: row.assigneeId, name: row.assigneeName } : null,
    assignedBy: { id: row.assignedById, name: row.assignedByName },
    priority: row.priority,
    remark: row.remark,
    createdAt: row.createdAt,
  }));
}

// The assignee pickers never load the whole directory — they ask for a
// page of matches as the admin types, so this stays cheap on a large team.
export const ASSIGNEE_SEARCH_LIMIT = 20;

export async function searchAssignableUsers(
  query: string = "",
  limit: number = ASSIGNEE_SEARCH_LIMIT
): Promise<TicketAssignee[]> {
  const trimmed = query.trim();
  // An empty query is the picker's first open: show the first page rather
  // than nothing, so choosing from a small team needs no typing.
  const pattern = `%${trimmed.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;

  return db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(trimmed === "" ? undefined : or(ilike(user.name, pattern), ilike(user.email, pattern)))
    .orderBy(asc(user.name))
    .limit(limit);
}

export async function listRelatedTickets(ticket: Pick<TicketWithMessages, "id" | "requesterEmail">, viewer: TicketViewer) {
  return db.select({ id: tickets.id, number: tickets.number, subject: tickets.subject }).from(tickets)
    .where(and(visibilityFilter(viewer), eq(tickets.requesterEmail, ticket.requesterEmail), ne(tickets.id, ticket.id)))
    .orderBy(desc(tickets.createdAt), desc(tickets.id)).limit(5);
}
