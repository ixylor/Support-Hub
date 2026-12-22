"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { STATUS_LABELS, type TicketStatus } from "@/lib/tickets/labels";
import { allowedTicketStatuses } from "@/lib/tickets/status-transitions";
import type { InboxRow } from "@/lib/tickets/inbox";
import type { TicketAssignee, TicketViewer } from "@/lib/tickets/queries";
import { AssigneeCombobox } from "./assignee-combobox";

export function TicketRows({ rows, viewer, children }: {
  rows: InboxRow[];
  viewer: TicketViewer;
  children: (selection: { selected: string[]; busy: boolean; toggle: (id: string, checked: boolean) => void }) => ReactNode;
}) {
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
    <>
      {rows.length > 0 && <label className="hidden shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground md:flex">
        <input type="checkbox" className="size-4 accent-primary" aria-label="Select all tickets"
          ref={(input) => { if (input) input.indeterminate = active.length > 0 && active.length < rows.length; }}
          checked={active.length === rows.length} disabled={busy}
          onChange={(event) => setSelected(event.target.checked ? rows.map(({ id }) => id) : [])} />
        Select all
      </label>}
      {active.length ? <div role="group" aria-label="Selected email" data-pause-ticket-refresh={busy ? "" : undefined} className="hidden shrink-0 flex-wrap items-center gap-2 border-b border-tint-border bg-tint p-2 text-sm md:flex">
        <span className="ml-1 tabular-nums">{active.length} selected</span>
        {admin ? <>
          <AssigneeCombobox currentUserId={viewer.id} value={assignee ?? null} onChange={setAssignee}
            trigger={<Button size="sm" variant="outline" disabled={busy}>{assignee === undefined ? "Choose assignee" : assignee?.name ?? "Unassigned"}</Button>} />
          <Button size="sm" variant="outline" disabled={busy || assignee === undefined} onClick={() => apply("assign")}>Assign</Button>
          <select aria-label="Bulk status" value={status} onChange={(event) => setStatus(event.target.value)}
            className="min-h-9 rounded-md border bg-background px-2" disabled={busy}>
            <option value="">Choose status</option>
            {statuses.map((value) => <option key={value} value={value}>{STATUS_LABELS[value]}</option>)}
          </select>
          <Button size="sm" variant="outline" disabled={busy || !status} onClick={() => apply("status")}>Change status</Button>
        </> : null}
        <Button size="sm" variant="outline" disabled={busy || !statuses.includes("resolved")} onClick={() => apply("resolve")}>Resolve</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setSelected([]); setFailures([]); }}>Clear selection</Button>
      </div> : null}
      {failures.length ? <ul role="alert" className="hidden max-h-24 shrink-0 overflow-y-auto border-b p-3 text-sm text-destructive md:block">
        {failures.map(({ id, subject, reason }) => <li key={id}>{subject} · {reason}</li>)}
      </ul> : null}
      {children({
        selected,
        busy,
        toggle: (id, checked) => setSelected((previous) => checked ? [...previous, id] : previous.filter((value) => value !== id)),
      })}
    </>
  );
}
