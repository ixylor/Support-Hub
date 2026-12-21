"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MailboxBadge } from "@/components/mailbox-badge";
import { CATEGORY_LABELS, STATUS_LABELS, type TicketStatus } from "@/lib/tickets/labels";
import type { TicketAssignee, TicketListItem, TicketViewer } from "@/lib/tickets/queries";
import { allowedTicketStatuses } from "@/lib/tickets/status-transitions";
import { cn } from "@/lib/utils";
import { AssigneeCombobox } from "./assignee-combobox";
import { LocalTime } from "./local-time";
import { TicketPriorityLabel, TicketStatusLabel } from "./ticket-labels";

const columns = [
  { name: "Subject", className: "w-[34%] lg:w-[29%]" },
  { name: "Status", className: "w-[20%] lg:w-[13%]" },
  { name: "Priority", className: "w-[12%] lg:w-[8%]" },
  { name: "Category", desktopOnly: true, className: "max-lg:hidden lg:w-[9%]" },
  { name: "Mailbox", className: "w-[21%] lg:w-[16%]" },
  { name: "Assignee", desktopOnly: true, className: "max-lg:hidden lg:w-[10%]" },
  { name: "Last activity", className: "w-[13%] lg:w-[10%]" },
];

export function TicketTable({ rows, viewer }: { rows: TicketListItem[]; viewer: TicketViewer }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [assignee, setAssignee] = useState<TicketAssignee | null | undefined>(undefined);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState<{ id: string; subject: string; reason: string }[]>([]);
  const active = rows.filter(({ id }) => selected.includes(id));
  const admin = viewer.role === "admin";
  const statuses = (Object.keys(STATUS_LABELS) as TicketStatus[]).filter((next) =>
    active.some((ticket) => allowedTicketStatuses(ticket.status).includes(next)));

  async function apply(action: "assign" | "status" | "resolve") {
    const targetStatus = action === "resolve" ? "resolved" : status;
    if (busy || !active.length || (action === "assign" ? !admin || assignee === undefined : !targetStatus)) return;
    setBusy(true);
    setFailures([]);
    const failed: typeof failures = [];
    for (const { id, subject } of active) {
      try {
        const endpoint = "/api/tickets/" + id + (action === "assign" ? "/assign" : "");
        const response = await fetch(endpoint, {
          method: action === "assign" ? "POST" : "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(action === "assign" ? { assigneeUserId: assignee?.id ?? null } : { status: targetStatus }),
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => null) as { error?: string } | null;
          throw new Error(payload?.error ?? "Could not update this ticket.");
        }
      } catch (error) {
        failed.push({ id, subject, reason: error instanceof Error ? error.message : "Could not update this ticket." });
      }
    }
    setFailures(failed);
    setSelected(failed.map(({ id }) => id));
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="hidden md:block">
      {active.length ? <div className="mb-2 hidden flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2 text-sm lg:flex">
        <span className="ml-1 tabular-nums">{active.length} selected</span>
        {admin ? <>
          <AssigneeCombobox currentUserId={viewer.id} value={assignee ?? null} onChange={setAssignee}
            trigger={<Button variant="outline" disabled={busy}>{assignee === undefined ? "Choose assignee" : assignee?.name ?? "Unassigned"}</Button>} />
          <Button variant="outline" disabled={busy || assignee === undefined} onClick={() => apply("assign")}>Assign</Button>
          <select aria-label="Bulk status" value={status} onChange={(event) => setStatus(event.target.value)}
            className="min-h-9 rounded-md border bg-background px-2" disabled={busy}>
            <option value="">Choose status</option>
            {statuses.map((value) => <option key={value} value={value}>{STATUS_LABELS[value]}</option>)}
          </select>
          <Button variant="outline" disabled={busy || !status} onClick={() => apply("status")}>Change status</Button>
        </> : null}
        <Button variant="outline" disabled={busy || !statuses.includes("resolved")} onClick={() => apply("resolve")}>Resolve</Button>
        <Button variant="ghost" disabled={busy} onClick={() => { setSelected([]); setFailures([]); }}>Clear selection</Button>
      </div> : null}
      {failures.length ? <ul role="alert" className="mb-2 rounded-md border p-3 text-sm text-destructive">
        {failures.map(({ id, subject, reason }) => <li key={id}>{subject} · {reason}</li>)}
      </ul> : null}
      <table className="w-full table-fixed text-sm">
        <colgroup>
          <col className="w-[5%] max-lg:hidden" />
          {columns.map(({ name, className }) => <col key={name} className={className} />)}
        </colgroup>
        <thead className="sticky top-0 z-10 bg-background text-left text-[13px] text-muted-foreground">
          <tr>
            <th scope="col" className="max-lg:hidden">
              <label className="flex min-h-11 items-center justify-center">
                <input
                  type="checkbox"
                  className="size-4 accent-foreground"
                  aria-label="Select all tickets"
                  ref={(input) => {
                    if (input) input.indeterminate = active.length > 0 && active.length < rows.length;
                  }}
                  checked={active.length === rows.length}
                  disabled={busy}
                  onChange={(event) => setSelected(event.target.checked ? rows.map(({ id }) => id) : [])}
                />
              </label>
            </th>
            {columns.map(({ name, desktopOnly }) => (
              <th key={name} scope="col" className={cn("border-y px-2 py-3 font-medium", desktopOnly && "max-lg:hidden")}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y border-b">
          {rows.map((ticket) => (
            <tr key={ticket.id} data-testid="ticket-row" data-selected={selected.includes(ticket.id)}
              className="cursor-pointer hover:bg-muted/40 data-[selected=true]:bg-muted/60"
              onClick={(event) => {
                const target = event.target as HTMLElement;
                if (!target.closest("a,button,input,label,[data-slot=tooltip-trigger]")) {
                  router.push("/dashboard/tickets/" + ticket.id);
                }
              }}>
              <td className="max-lg:hidden">
                <label className="flex min-h-11 items-center justify-center">
                  <input
                    type="checkbox"
                    className="size-4 accent-foreground"
                    aria-label={"Select " + ticket.subject}
                    checked={selected.includes(ticket.id)}
                    disabled={busy}
                    onChange={(event) => setSelected(event.target.checked
                      ? [...selected, ticket.id]
                      : selected.filter((id) => id !== ticket.id))}
                  />
                </label>
              </td>
              <td className={cn("border-l-2 border-transparent px-2 py-3", ticket.status === "pending_review" && "border-warning")}>
                <Link className="block truncate text-base font-medium hover:underline" title={ticket.subject} href={"/dashboard/tickets/" + ticket.id}>{ticket.subject}</Link>
                <span title={ticket.requesterEmail} className="block truncate text-[13px] text-muted-foreground">{ticket.requesterEmail}</span>
              </td>
              <td className="px-2"><TicketStatusLabel status={ticket.status} /></td>
              <td className="px-2"><TicketPriorityLabel priority={ticket.priority} /></td>
              <td className="truncate px-2 text-muted-foreground max-lg:hidden" title={ticket.category ? CATEGORY_LABELS[ticket.category] : undefined}>{ticket.category && CATEGORY_LABELS[ticket.category]}</td>
              <td className="px-2"><MailboxBadge mailbox={ticket.mailbox} className="max-w-full text-[13px]" web={ticket.source === "web"} /></td>
              <td className="truncate px-2 text-muted-foreground max-lg:hidden" title={ticket.assignee?.name}>{ticket.assignee?.name ?? "Unassigned"}</td>
              <td className="px-2 text-[13px] text-muted-foreground tabular-nums"><LocalTime at={ticket.lastMessageAt} relative compact /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
