import { PRIORITY_LABELS, STATUS_LABELS, type TicketStatus } from "@/lib/tickets/labels";
import type { TicketPriority } from "@/lib/tickets/queries";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const open = ["bg-status-open text-status-open-ink", "bg-status-open-dot"];
const colors: Record<TicketStatus, string[]> = {
  new: open,
  approved: open,
  escalated: open,
  pending_review: ["bg-status-review text-status-review-ink", "bg-status-review-dot"],
  waiting_on_customer: ["bg-status-waiting text-status-waiting-ink", "bg-status-waiting-dot"],
  resolved: ["bg-status-resolved text-status-resolved-ink", "bg-status-resolved-dot"],
  triaged_out: ["bg-status-filed text-status-filed-ink", "bg-status-filed-dot"],
};

export function TicketStatusLabel({ status, reader = false, tag }: { status: TicketStatus; reader?: boolean; tag?: "Reply ready" | "Needs a person" }) {
  const [color, dot] = colors[status];
  return (
    <Badge data-testid="ticket-status" variant="secondary" className={cn(
      "max-w-full rounded-sm border-transparent px-2 text-[13px] normal-case",
      reader && "h-9 gap-2 rounded-md px-3 font-semibold",
      tag === "Reply ready" ? "bg-reply-tag text-tint-ink" : color,
    )}>
      {reader && <span aria-hidden="true" className={cn("size-2 rounded-full", dot)} />}
      {tag ?? (reader && ["new", "approved", "escalated"].includes(status) ? "Open" : STATUS_LABELS[status])}
    </Badge>
  );
}

export function TicketPriorityLabel({ priority }: { priority: TicketPriority | null }) {
  return priority ? <span className={cn("whitespace-nowrap text-[13px]", (priority === "high" || priority === "urgent") && "font-semibold text-destructive")}>{PRIORITY_LABELS[priority]}</span> : null;
}
