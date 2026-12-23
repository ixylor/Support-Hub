import { parseTicketNumber } from "./reference";
import type { MailboxBadgeMailbox } from "@/lib/mailbox/types";
import { CATEGORY_LABELS, PRIORITY_LABELS, STATUS_LABELS, type TicketStatus } from "./labels";
import type { TicketListItem, TicketViewer } from "./queries";

export const TICKETS_PATH = "/dashboard/tickets";

export const FOLDERS = [
  { value: "inbox", label: "Inbox" },
  { value: "needs_review", label: "Needs review" },
  { value: "open", label: "Open" },
  { value: "waiting_on_customer", label: "Waiting on customer" },
  { value: "triaged_out", label: "No reply needed" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All tickets" },
] as const;

export type Folder = typeof FOLDERS[number]["value"];
export type InboxRow = Pick<TicketListItem, "id" | "number" | "subject" | "requesterEmail" | "status" | "priority" | "category" | "lastMessageAt" | "source" | "mailboxProvider"> & {
  assigneeId: string | null;
  mailbox: Pick<MailboxBadgeMailbox, "id" | "address">;
  senderName: string | null;
  preview: string | null;
  customerNotIncluded: boolean;
  approvalKind: TicketListItem["approvalKind"];
};

export type InboxMailbox = { id: string; address: string; lastPolledAt: Date | null };
export type FilterField = { key: string; label: string; options: [string, string][] };

const OPEN_STATUSES: TicketStatus[] = ["new", "approved", "escalated"];

export function inFolder(status: TicketStatus, folder: Folder) {
  switch (folder) {
    case "inbox": return status !== "resolved" && status !== "triaged_out";
    case "needs_review": return status === "pending_review";
    case "open": return OPEN_STATUSES.includes(status);
    case "all": return true;
    default: return status === folder;
  }
}

export function countFolders(rows: Pick<InboxRow, "status">[]) {
  return Object.fromEntries(
    FOLDERS.map(({ value }) => [value, rows.filter(({ status }) => inFolder(status, value)).length]),
  ) as Record<Folder, number>;
}

export function selectedFolder(query: URLSearchParams, isAdmin: boolean): Folder {
  const legacy = query.get("filter");
  const requested = query.get("queue") ?? legacy;
  const folder = FOLDERS.find(({ value }) => value === requested)?.value;
  if (folder && (folder !== "triaged_out" || isAdmin)) return folder;
  if (query.has("status") || ["mine", "unassigned", "escalated"].some((value) => value === legacy)) return "all";
  return "inbox";
}

export function inboxFields(mailboxes: InboxMailbox[], isAdmin: boolean): FilterField[] {
  const fields: FilterField[] = [
    { key: "status", label: "Status", options: Object.entries(STATUS_LABELS).filter(([value]) => isAdmin || value !== "triaged_out") },
    { key: "category", label: "Category", options: Object.entries(CATEGORY_LABELS) },
    { key: "priority", label: "Priority", options: Object.entries(PRIORITY_LABELS) },
    { key: "mailbox", label: "Mailbox", options: mailboxes.map(({ id, address }) => [id, address]) },
    { key: "source", label: "Source", options: [["email", "Email"], ["web", "Web form"], ["microsoft", "Outlook"], ["google", "Google Workspace"]] },
  ];
  if (isAdmin) fields.push(
    { key: "assignee", label: "Assignment", options: [["mine", "Mine"], ["unassigned", "Unassigned"]] },
    { key: "showTriagedOut", label: "Triaged out", options: [["true", "Show triaged out"]] },
  );
  return fields;
}

export function inboxFilters(query: URLSearchParams, fields: FilterField[]) {
  const legacy = query.get("filter");
  const filters: Record<string, string> = {};
  for (const { key, options } of fields) {
    const value = query.get(key) ?? (key === "assignee" || (key === "status" && legacy === "escalated") ? legacy : null);
    if (value && options.some(([option]) => option === value)) filters[key] = value;
  }
  return filters;
}

export function filterInbox(rows: InboxRow[], viewer: TicketViewer, folder: Folder, filters: Record<string, string>, search: string) {
  const term = search.trim().toLowerCase();
  const number = parseTicketNumber(term);
  return rows.filter((ticket) => (
    (ticket.number === number || inFolder(ticket.status, folder)) &&
    (ticket.status !== "triaged_out" || (viewer.role === "admin" && (ticket.number === number || folder === "triaged_out" || filters.status === "triaged_out" || filters.showTriagedOut))) &&
    (!filters.status || ticket.status === filters.status) &&
    (!filters.category || ticket.category === filters.category) &&
    (!filters.priority || ticket.priority === filters.priority) &&
    (!filters.mailbox || ticket.mailbox.id === filters.mailbox) &&
    (!filters.source || ticket.source === filters.source || (ticket.source === "email" && ticket.mailboxProvider === filters.source)) &&
    (!filters.assignee || (filters.assignee === "mine" ? ticket.assigneeId === viewer.id : !ticket.assigneeId)) &&
    (!term || ticket.number === number || [ticket.senderName, ticket.requesterEmail, ticket.subject, ticket.category && CATEGORY_LABELS[ticket.category]]
      .some((value) => value?.toLowerCase().includes(term)))
  ));
}

export function groupInbox(rows: InboxRow[], now: Date, timeZone: string) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const today = day.format(now);
  // Use a calendar date before subtracting a day so daylight-saving changes don't shift the boundary.
  const parts = Object.fromEntries(day.formatToParts(now).map(({ type, value }) => [type, value]));
  const yesterday = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) - 1));
  const previousDay = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(yesterday);
  const groups = { "Needs you": [], Today: [], Yesterday: [], Earlier: [] } satisfies Record<string, InboxRow[]>;
  const byGroup: Record<keyof typeof groups, InboxRow[]> = groups;
  for (const row of rows) {
    const date = day.format(row.lastMessageAt);
    const group = row.status === "pending_review" ? "Needs you" : date === today ? "Today" : date === previousDay ? "Yesterday" : "Earlier";
    byGroup[group].push(row);
  }
  return Object.entries(byGroup).filter(([, items]) => items.length).map(([label, items]) => ({ label, rows: items }));
}

export function ticketHref(query: URLSearchParams, id?: string) {
  const suffix = query.toString();
  return TICKETS_PATH + (id ? "/" + id : "") + (suffix ? "?" + suffix : "");
}

export function folderHref(query: URLSearchParams, value: Folder, isAdmin: boolean) {
  const next = new URLSearchParams(query);
  if (next.get("filter") === "escalated" && !next.has("status")) next.set("status", "escalated");
  const legacy = next.get("filter");
  if (isAdmin && (legacy === "mine" || legacy === "unassigned") && !next.has("assignee")) next.set("assignee", legacy);
  next.delete("filter");
  next.set("queue", value);
  return ticketHref(next);
}
