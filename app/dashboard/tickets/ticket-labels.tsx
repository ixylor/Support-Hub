import { CATEGORY_LABELS, PRIORITY_LABELS, STATUS_LABELS } from "@/lib/tickets/labels";
import type { TicketListItem, TicketPriority } from "@/lib/tickets/queries";
import { cn } from "@/lib/utils";

const dotColors: Record<TicketPriority, string> = {
  low: "bg-muted-foreground",
  medium: "bg-info",
  high: "bg-destructive/65",
  urgent: "bg-destructive",
};

export function TicketStatusLabel({ status }: { status: TicketListItem["status"] }) {
  return <span data-testid="ticket-status" className={cn("inline-block max-w-full rounded-sm px-1.5 py-0.5 text-[13px] leading-tight", status === "pending_review" ? "bg-warning-subtle font-semibold" : "bg-muted")}>{STATUS_LABELS[status]}</span>;
}

export function TicketPriorityLabel({ priority }: { priority: TicketPriority | null }) {
  return priority ? <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px]">
    <span aria-hidden="true" className={cn("size-1.5 rounded-full", dotColors[priority])} />{PRIORITY_LABELS[priority]}
  </span> : null;
}

export { CATEGORY_LABELS };

