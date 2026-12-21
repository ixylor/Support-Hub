"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";
import { allowedTicketStatuses } from "@/lib/tickets/status-transitions";
import { Spinner } from "@/components/ui/spinner";
import {
  CATEGORY_LABELS,
  PRIORITIES,
  PRIORITY_LABELS,
  PRIORITY_VARIANTS,
  STATUS_DOT_COLORS,
  STATUS_LABELS,
  STATUS_VARIANTS,
  type TicketStatus,
} from "@/lib/tickets/labels";
import type { TicketAssignee, TicketPriority } from "@/lib/tickets/queries";
import { cn } from "cn";
import { AssigneeCombobox } from "./assignee-combobox";

type AssignPayload = {
  assigneeUserId?: string | null;
  priority?: TicketPriority | null;
  category?: keyof typeof CATEGORY_LABELS | null;
};

type StatusPayload = { status: TicketStatus };

function StatusBadge({ status, title }: { status: TicketStatus; title?: string }) {
  return (
    <Badge variant={STATUS_VARIANTS[status]} title={title}>
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", STATUS_DOT_COLORS[status])} />
      {STATUS_LABELS[status]}
    </Badge>
  );
}

// Shared plumbing for both pickers: POST the one field that changed, then
// let the server re-render the row. Fields left out are untouched, so
// changing a priority can't clobber an assignee set from another tab.
function useInlineAssign(ticketId: string) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  async function submit(payload: AssignPayload) {
    if (saving) return;
    setSaving(true);
    setFailed(null);
    try {
      const response = await fetch(`/api/tickets/${ticketId}/assign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        if (response.status === 409) {
          toast.add({ description: payload?.error ?? "Could not save.", type: "error" });
          router.refresh();
          return;
        }
        throw new Error(payload?.error ?? "Could not save the assignment.");
      }
      router.refresh();
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "Could not save. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return { submit, saving, failed };
}

function useStatusUpdate(ticketId: string) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  async function submit({ status }: StatusPayload) {
    if (saving) return;
    setSaving(true);
    setFailed(null);
    try {
      const response = await fetch(`/api/tickets/${ticketId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        if (response.status === 409) {
          toast.add({ description: payload?.error ?? "Could not save.", type: "error" });
          router.refresh();
          return;
        }
        throw new Error(payload?.error ?? "Could not update the status.");
      }
      router.refresh();
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "Could not save. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return { submit, saving, failed };
}

// A cell that looks like plain text until you hover it, the way GitHub's
// sidebar fields do.
const TRIGGER_CLASS =
  "flex min-h-11 w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left text-sm transition-colors hover:bg-muted focus-visible:bg-muted disabled:opacity-60";

function FailureMark({ failed }: { failed: string | null }) {
  return failed ? <span role="alert" className="whitespace-normal text-xs text-destructive">{failed}</span> : null;
}

export function AssigneePicker({
  ticketId,
  currentAssignee,
  currentUserId,
}: {
  ticketId: string;
  currentAssignee: TicketAssignee | null;
  currentUserId: string;
}) {
  const { submit, saving, failed } = useInlineAssign(ticketId);

  async function choose(assignee: TicketAssignee | null) {
    if ((assignee?.id ?? null) === (currentAssignee?.id ?? null)) {
      return;
    }
    await submit({ assigneeUserId: assignee?.id ?? null });
  }

  return (
    <AssigneeCombobox
      value={currentAssignee}
      onChange={choose}
      currentUserId={currentUserId}
      trigger={
        <button
          type="button"
          className={TRIGGER_CLASS}
          disabled={saving} aria-busy={saving} data-pause-ticket-refresh={saving ? "" : undefined}
          aria-label={
            currentAssignee ? `Assigned to ${currentAssignee.name}. Change.` : "Assign this ticket"
          }
        >
          {saving ? <Spinner className="size-3.5" /> : null}
          <span className={cn("truncate", !currentAssignee && "text-muted-foreground")}>
            {currentAssignee ? currentAssignee.name : "Unassigned"}
          </span>
          <FailureMark failed={failed} />
        </button>
      }
    />
  );
}

const NO_PRIORITY_VALUE = "__none__";

export function PriorityPicker({
  ticketId,
  currentPriority,
}: {
  ticketId: string;
  currentPriority: TicketPriority | null;
}) {
  const [open, setOpen] = useState(false);
  const { submit, saving, failed } = useInlineAssign(ticketId);

  async function choose(priority: TicketPriority | null) {
    setOpen(false);
    if (priority === currentPriority) {
      return;
    }
    await submit({ priority });
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className={TRIGGER_CLASS}
            disabled={saving} aria-busy={saving} data-pause-ticket-refresh={saving ? "" : undefined}
            aria-label={
              currentPriority
                ? `Priority ${PRIORITY_LABELS[currentPriority]}. Change.`
                : "Set a priority"
            }
          >
            {saving ? <Spinner className="size-3.5" /> : null}
            {currentPriority ? (
              <Badge variant={PRIORITY_VARIANTS[currentPriority]}>
                {PRIORITY_LABELS[currentPriority]}
              </Badge>
            ) : (
              <span className="text-muted-foreground">&mdash;</span>
            )}
            <FailureMark failed={failed} />
          </button>
        }
      />
      <PopoverContent className="w-52 p-0" align="start">
        {/* Four fixed options — small enough to filter in the browser. */}
        <Command>
          <CommandInput placeholder="Search priority..." />
          <CommandList>
            <CommandEmpty>No match.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value={NO_PRIORITY_VALUE}
                keywords={["none", "clear", "no priority"]}
                data-checked={currentPriority === null}
                onSelect={() => choose(null)}
              >
                <span className="text-muted-foreground">No priority</span>
              </CommandItem>
              {PRIORITIES.map((value) => (
                <CommandItem
                  key={value}
                  value={value}
                  keywords={[PRIORITY_LABELS[value]]}
                  data-checked={value === currentPriority}
                  onSelect={() => choose(value)}
                >
                  <Badge variant={PRIORITY_VARIANTS[value]}>{PRIORITY_LABELS[value]}</Badge>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function StatusPicker({
  ticketId,
  currentStatus,
  isAdmin,
  blockedReason,
}: {
  ticketId: string;
  currentStatus: TicketStatus;
  isAdmin: boolean;
  blockedReason?: string;
}) {
  const [open, setOpen] = useState(false);
  const { submit, saving, failed } = useStatusUpdate(ticketId);
  const statusOptions = allowedTicketStatuses(currentStatus);

  if (!isAdmin) {
    if (!statusOptions.includes("resolved")) {
      return <StatusBadge status={currentStatus} />;
    }
    return (
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={currentStatus} />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={saving} aria-busy={saving} data-pause-ticket-refresh={saving ? "" : undefined}
          onClick={() => submit({ status: "resolved" })}
        >
          {saving ? <Spinner className="size-3.5" /> : <CheckCircle2 />}
          Resolve ticket
        </Button>
        <FailureMark failed={failed} />
      </div>
    );
  }

  async function choose(status: TicketStatus) {
    setOpen(false);
    if (status !== currentStatus) await submit({ status });
  }

  return (
    <div className="flex items-center gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              className={TRIGGER_CLASS}
              disabled={saving || !!blockedReason} aria-busy={saving} data-pause-ticket-refresh={saving ? "" : undefined}
            title={blockedReason}
            aria-label={`Status ${STATUS_LABELS[currentStatus]}. Change.`}
            >
              {saving ? <Spinner className="size-3.5" /> : null}
              <StatusBadge status={currentStatus} />
              <FailureMark failed={failed} />
            </button>
          }
        />
        <PopoverContent className="w-56 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search status..." />
            <CommandList>
              <CommandEmpty>No match.</CommandEmpty>
              <CommandGroup>
                {statusOptions.map((status) => (
                  <CommandItem
                    key={status}
                    value={status}
                    keywords={[STATUS_LABELS[status]]}
                    data-checked={status === currentStatus}
                    onSelect={() => choose(status)}
                  >
                    <StatusBadge status={status} />
                    {status === "resolved" ? (
                      <span className="ml-auto text-xs text-muted-foreground">Resolve ticket</span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}

export function CategoryPicker({ ticketId, category }: { ticketId: string; category: keyof typeof CATEGORY_LABELS | null }) {
  const { submit, saving, failed } = useInlineAssign(ticketId);
  return (
    <div className="min-w-0">
      <select aria-label="Category" className="min-h-11 w-full rounded-md border bg-background px-2 text-sm"
        value={category ?? ""} disabled={saving} data-pause-ticket-refresh={saving ? "" : undefined}
        onChange={(event) => submit({ category: (event.target.value || null) as keyof typeof CATEGORY_LABELS | null })}>
        <option value="">No category</option>
        {Object.entries(CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <FailureMark failed={failed} />
    </div>
  );
}

export function ResolveTicket({ ticketId, reason }: { ticketId: string; reason?: string }) {
  const { submit, saving, failed } = useStatusUpdate(ticketId);
  return (
    <>
      <Button variant="outline" title={reason} disabled={saving || !!reason}
        data-pause-ticket-refresh={saving ? "" : undefined} onClick={() => submit({ status: "resolved" })}>Resolve</Button>
      <FailureMark failed={failed} />
    </>
  );
}
