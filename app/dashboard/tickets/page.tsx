import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { listTickets, type TicketListItem, type TicketViewer } from "@/lib/tickets/queries";
import { CATEGORY_LABELS, PRIORITY_LABELS, STATUS_LABELS } from "@/lib/tickets/labels";
import { MailboxBadge } from "@/components/mailbox-badge";
import { PageHeader } from "@/components/dashboard/page-header";
import { cn } from "@/lib/utils";
import { TicketTable } from "./ticket-table";
import { LocalTime } from "./local-time";
import { QueueControls, type FilterField } from "./queue-controls";
import { TicketPriorityLabel, TicketStatusLabel } from "./ticket-labels";

const QUEUES: { value: string; label: string; statuses?: TicketListItem["status"][] }[] = [
  { value: "needs_review", label: "Needs review", statuses: ["pending_review"] },
  { value: "open", label: "Open", statuses: ["new", "approved", "escalated"] },
  { value: "waiting_on_customer", label: "Waiting on customer", statuses: ["waiting_on_customer"] },
  { value: "resolved", label: "Resolved", statuses: ["resolved"] },
  { value: "all", label: "All" },
];

export default async function TicketsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");
  const viewer: TicketViewer = { id: session.user.id, role: (session.user as { role: "agent" | "admin" }).role };
  const isAdmin = viewer.role === "admin";
  const query = await searchParams;
  const legacy = typeof query.filter === "string" ? query.filter : "";
  const allRows = await listTickets(viewer, "all", { showTriagedOut: isAdmin });
  const mailboxes = Array.from(new Map(allRows.map(({ mailbox }) => [mailbox.id, mailbox.address])));
  mailboxes.sort((a, b) => a[1].localeCompare(b[1]));
  const fields: FilterField[] = [
    { key: "status", label: "Status", options: Object.entries(STATUS_LABELS).filter(([status]) => isAdmin || status !== "triaged_out") },
    { key: "category", label: "Category", options: Object.entries(CATEGORY_LABELS) },
    { key: "priority", label: "Priority", options: Object.entries(PRIORITY_LABELS) },
    { key: "mailbox", label: "Mailbox", options: mailboxes },
    { key: "source", label: "Source", options: [["email", "Email"], ["web", "Web form"], ["microsoft", "Outlook"], ["google", "Google Workspace"]] },
  ];
  if (isAdmin) fields.push(
    { key: "assignee", label: "Assignment", options: [["mine", "Mine"], ["unassigned", "Unassigned"]] },
    { key: "showTriagedOut", label: "Triaged out", options: [["true", "Show triaged out"]] },
  );
  const filters: Record<string, string> = {};
  for (const { key, options } of fields) {
    const value = query[key] ?? (key === "assignee" ? legacy : key === "status" && legacy === "escalated" ? legacy : undefined);
    if (typeof value === "string" && options.some(([option]) => option === value)) filters[key] = value;
  }
  const filtered = allRows.filter((ticket) => (
    (filters.showTriagedOut || filters.status === "triaged_out" || ticket.status !== "triaged_out") &&
    (!filters.status || ticket.status === filters.status) &&
    (!filters.category || ticket.category === filters.category) &&
    (!filters.priority || ticket.priority === filters.priority) &&
    (!filters.mailbox || ticket.mailbox.id === filters.mailbox) &&
    (!filters.source || ticket.source === filters.source || (ticket.source === "email" && ticket.mailboxProvider === filters.source)) &&
    (!filters.assignee || (filters.assignee === "mine" ? ticket.assignee?.id === viewer.id : !ticket.assignee))
  ));
  const queues = QUEUES.map(({ value, label, statuses }) => ({
    value, label, rows: statuses ? filtered.filter(({ status }) => statuses.includes(status)) : filtered,
  }));
  const selected = queues.find(({ value }) => value === (query.queue ?? legacy))
    ?? (["mine", "unassigned", "escalated"].includes(legacy) || filters.status ? queues[4] : queues[0].rows.length ? queues[0] : queues[1]);
  const emptyDescription = Object.keys(filters).length ? "Try removing a filter or selecting another queue."
    : selected.value === "needs_review" ? "New email is checked every minute."
    : !isAdmin && allRows.length === 0 ? "Tickets appear here once an admin assigns one to you."
    : allRows.length === 0 ? "Connect a mailbox in Integrations to receive tickets."
    : "Select another queue to see more tickets.";

  return (
    <div className="mx-auto w-full min-w-0 max-w-[1440px]">
      <PageHeader title="Tickets" description="Review incoming mail and follow up with customers." />
      <QueueControls queues={queues.map(({ value, label, rows }) => ({ value, label, count: rows.length }))}
        queue={selected.value} fields={fields} filters={filters} />
      {selected.rows.length === 0 ? (
        <div className="rounded-md border px-5 py-12 text-center">
          <h2 className="text-base font-medium">{selected.value === "needs_review" ? "Nothing needs review" : "No tickets in this queue"}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{emptyDescription}</p>
        </div>
      ) : (
        <>
          <ul aria-label="Tickets" className="divide-y border-y md:hidden">
            {selected.rows.map((ticket) => (
              <li key={ticket.id} data-testid="ticket-row">
                <Link href={"/dashboard/tickets/" + ticket.id} aria-label={ticket.subject}
                  className={cn("grid min-h-20 min-w-0 grid-cols-[minmax(0,1fr)_4ch] gap-x-2 gap-y-1 border-l-2 border-transparent py-3 pr-2 pl-2.5 hover:bg-muted/50 focus-visible:outline-offset-[-2px]", ticket.status === "pending_review" && "border-warning")}>
                  <span className={cn("line-clamp-2 break-words text-base leading-tight", ticket.status === "pending_review" ? "font-semibold" : "font-medium")}>{ticket.subject}</span>
                  <span className="text-right text-[13px] text-muted-foreground tabular-nums"><LocalTime at={ticket.lastMessageAt} relative compact /></span>
                  <span className="col-span-2 truncate text-[13px] text-muted-foreground">{ticket.requesterEmail}</span>
                  <span className="col-span-2 flex min-w-0 items-center gap-2 text-[13px]">
                    <TicketStatusLabel status={ticket.status} />
                    <TicketPriorityLabel priority={ticket.priority} />
                    <MailboxBadge mailbox={ticket.mailbox} className="min-w-0" compact web={ticket.source === "web"} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <TicketTable key={JSON.stringify([selected.value, filters])} rows={selected.rows} viewer={viewer} />
        </>
      )}
    </div>
  );
}
