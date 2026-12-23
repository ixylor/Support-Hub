import "server-only";

import { FOLDERS, inFolder, countFolders, type Folder, type InboxMailbox, type InboxRow } from "@/lib/tickets/inbox";
import { listInboxFolderCounts, listInboxMailboxes, listTickets, type TicketViewer } from "@/lib/tickets/queries";

export async function loadInbox(viewer: TicketViewer) {
  const [tickets, connections] = await Promise.all([
    listTickets(viewer, "all", { showTriagedOut: viewer.role === "admin", includeInboxPreview: true }),
    viewer.role === "admin" ? listInboxMailboxes() : [],
  ]);
  const mailboxes = new Map<string, InboxMailbox>(connections.map((mailbox) => [mailbox.id, mailbox]));
  const rows: InboxRow[] = tickets.map((ticket) => {
    const { id, address } = ticket.mailbox;
    mailboxes.set(id, { id, address, lastPolledAt: ticket.lastPolledAt ?? null });
    return {
      id: ticket.id,
      number: ticket.number,
      subject: ticket.subject,
      requesterEmail: ticket.requesterEmail,
      senderName: ticket.senderName ?? null,
      preview: ticket.preview ?? null,
      customerNotIncluded: ticket.customerNotIncluded ?? false,
      approvalKind: ticket.approvalKind,
      status: ticket.status,
      priority: ticket.priority,
      category: ticket.category,
      assigneeId: ticket.assignee?.id ?? null,
      mailbox: { id, address },
      mailboxProvider: ticket.mailboxProvider,
      source: ticket.source,
      lastMessageAt: ticket.lastMessageAt,
    };
  });
  return { rows, counts: countFolders(rows), now: Date.now(), mailboxes: [...mailboxes.values()].sort((a, b) => a.address.localeCompare(b.address)) };
}

export async function loadFolderCounts(viewer: TicketViewer) {
  const totals = await listInboxFolderCounts(viewer);
  return Object.fromEntries(FOLDERS.map(({ value }) => [
    value, totals.reduce((sum, row) => sum + (inFolder(row.status, value) ? row.total : 0), 0),
  ])) as Record<Folder, number>;
}
