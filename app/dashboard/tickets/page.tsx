import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { listTickets, type TicketListItem, type TicketViewer } from "@/lib/tickets/queries";
import {
  CATEGORY_LABELS,
  PRIORITY_LABELS,
  PRIORITY_VARIANTS,
} from "@/lib/tickets/labels";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { AssigneePicker, PriorityPicker, StatusPicker } from "./ticket-pickers";
import { DeleteTicket } from "./[ticketId]/delete-ticket";
import { LocalTime } from "./local-time";

const QUEUES: { value: string; label: string; statuses?: TicketListItem["status"][] }[] = [
  { value: "all", label: "All" },
  { value: "needs_review", label: "Needs review", statuses: ["pending_review"] },
  { value: "open", label: "Open", statuses: ["new", "approved", "waiting_on_customer"] },
  { value: "escalated", label: "Escalated", statuses: ["escalated"] },
  { value: "resolved", label: "Resolved", statuses: ["resolved"] },
];

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string; showTriagedOut?: string }>;
}) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    redirect("/login");
  }

  const viewer: TicketViewer = {
    id: session.user.id,
    role: (session.user as { role: "agent" | "admin" }).role,
  };
  const isAdmin = viewer.role === "admin";

  const query = await searchParams;
  const showTriagedOut = isAdmin && query.showTriagedOut === "true";
  const allRows = await listTickets(viewer, "all", { showTriagedOut });
  const queues = [...QUEUES.map(({ value, label, statuses }) => ({
    value, label, rows: statuses ? allRows.filter((ticket) => statuses.includes(ticket.status)) : allRows,
  })), ...(isAdmin ? [
    { value: "mine", label: "Mine", rows: allRows.filter(({ assignee }) => assignee?.id === viewer.id) },
    { value: "unassigned", label: "Unassigned", rows: allRows.filter(({ assignee }) => !assignee) },
  ] : [])];
  const queue = queues.find(({ value }) => value === query.filter) ?? queues[0];
  const { value: filter, rows: ticketRows } = queue;

  function filterHref(value: string): string {
    const params = new URLSearchParams();
    if (value !== "all") params.set("filter", value);
    if (showTriagedOut) params.set("showTriagedOut", "true");
    const suffix = params.toString();
    return suffix ? `/dashboard/tickets?${suffix}` : "/dashboard/tickets";
  }

  function triagedOutHref(): string {
    const params = new URLSearchParams();
    if (filter !== "all") params.set("filter", filter);
    if (!showTriagedOut) params.set("showTriagedOut", "true");
    const suffix = params.toString();
    return suffix ? `/dashboard/tickets?${suffix}` : "/dashboard/tickets";
  }

  const filterBar = (
    <nav aria-label="Ticket queues" className="mb-4 flex flex-wrap items-center gap-1 border-b pb-2">
      {queues.map(({ value, label, rows }) => (
        // Styled as a button but genuinely a link: it navigates, and
        // wrapping it in <Button> would strip that from assistive tech.
        <Link
          key={value}
          href={filterHref(value)}
          aria-current={filter === value ? "page" : undefined}
          className={buttonVariants({
            className: "normal-case tracking-normal",
            size: "sm",
            variant: filter === value ? "secondary" : "ghost",
          })}
        >
          {label}<span className="text-xs tabular-nums text-muted-foreground">{rows.length}</span>
        </Link>
      ))}
      {isAdmin ? <Link
        href={triagedOutHref()}
        className={buttonVariants({
          className: "normal-case tracking-normal",
          size: "sm",
          variant: showTriagedOut ? "secondary" : "ghost",
        })}
      >
        {showTriagedOut ? "Hide triaged out" : "Show triaged out"}
      </Link> : null}
    </nav>
  );

  return (
    <div className="mx-auto w-full max-w-[1600px] [&_[data-slot=button]]:normal-case [&_[data-slot=button]]:tracking-normal">
      <h1 className="mb-4 text-xl font-semibold tracking-tight">Tickets</h1>
      {filterBar}
      {ticketRows.length === 0 ? (
        <Empty className="min-h-72 rounded-xl border bg-card">
          <EmptyHeader>
            <EmptyTitle>{filter === "all" ? "No tickets yet" : "Nothing here"}</EmptyTitle>
            <EmptyDescription>
              {!isAdmin && filter === "all" ? (
                "Tickets appear here once an admin assigns one to you."
              ) : filter === "mine" ? (
                "No tickets are assigned to you right now."
              ) : filter === "unassigned" ? (
                "Every ticket currently has an owner."
              ) : filter === "needs_review" ? (
                "No tickets are waiting for review."
              ) : filter !== "all" ? (
                "No tickets in this queue."
              ) : (
                <>
                  Tickets appear here once a support mailbox is connected and polled for new mail.
                  Connect one on the{" "}
                  <Link href="/dashboard/settings/integrations">Integrations</Link> page.
                </>
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table className="min-w-[900px]">
            <TableHeader>
              <TableRow>
                <TableHead>Subject</TableHead>
                <TableHead>Requester</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Priority</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Assignee</TableHead>
                <TableHead className="text-right">Messages</TableHead>
                <TableHead>Last activity</TableHead>
                {isAdmin ? <TableHead className="text-right">Actions</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {ticketRows.map((ticket) => (
                <TableRow key={ticket.id}>
                  <TableCell className="max-w-xs truncate font-medium">
                    <Link href={`/dashboard/tickets/${ticket.id}`} className="hover:underline">
                      {ticket.subject}
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{ticket.requesterEmail}</TableCell>
                  <TableCell>
                    <StatusPicker ticketId={ticket.id} currentStatus={ticket.status} isAdmin={isAdmin} />
                  </TableCell>
                  <TableCell>
                    {isAdmin ? (
                      <PriorityPicker ticketId={ticket.id} currentPriority={ticket.priority} />
                    ) : ticket.priority ? (
                      <Badge variant={PRIORITY_VARIANTS[ticket.priority]} className="normal-case tracking-normal">
                        {PRIORITY_LABELS[ticket.priority]}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">&mdash;</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {ticket.category ? <Badge variant="outline" className="rounded bg-muted px-2 py-0.5 normal-case tracking-normal">{CATEGORY_LABELS[ticket.category]}</Badge> : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell>
                    {isAdmin ? (
                      <AssigneePicker
                        ticketId={ticket.id}
                        currentAssignee={ticket.assignee}
                        currentUserId={viewer.id}
                      />
                    ) : ticket.assignee ? (
                      ticket.assignee.name
                    ) : (
                      <span className="text-muted-foreground">Unassigned</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{ticket.messageCount}</TableCell>
                  <TableCell className="text-muted-foreground tabular-nums">
                    <LocalTime at={ticket.lastMessageAt} relative />
                  </TableCell>
                  {isAdmin ? (
                    <TableCell className="text-right">
                      {ticket.status === "resolved" || ticket.status === "triaged_out" ? (
                        <DeleteTicket ticketId={ticket.id} compact />
                      ) : (
                        <span
                          className="text-xs text-muted-foreground"
                          title="Complete the ticket before deleting it"
                        >
                          —
                        </span>
                      )}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
