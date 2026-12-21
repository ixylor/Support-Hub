import type { VariantProps } from "class-variance-authority";
import type { badgeVariants } from "@/components/ui/badge";
import type { tickets } from "@/lib/db/schema";

export type TicketStatus = (typeof tickets.status.enumValues)[number];
type TicketPriority = (typeof tickets.priority.enumValues)[number];
type BadgeVariant = VariantProps<typeof badgeVariants>["variant"];

// Shared by the ticket list and the thread view so the two can't drift
// apart on wording or colour.
export const STATUS_LABELS: Record<TicketStatus, string> = {
  new: "New",
  pending_review: "Needs review",
  approved: "Approved",
  escalated: "Escalated",
  resolved: "Resolved",
  waiting_on_customer: "Waiting on customer",
  triaged_out: "Triaged out",
};

export const STATUS_VARIANTS: Record<TicketStatus, BadgeVariant> = {
  new: "default",
  pending_review: "secondary",
  approved: "secondary",
  escalated: "destructive",
  resolved: "outline",
  waiting_on_customer: "secondary",
  triaged_out: "outline",
};

export const CATEGORY_LABELS = {
  billing: "Billing",
  technical: "Technical",
  general: "General",
  other: "Other",
} as const;

export const PRIORITY_LABELS: Record<TicketPriority, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  urgent: "Urgent",
};

export const PRIORITY_VARIANTS: Record<TicketPriority, BadgeVariant> = {
  low: "outline",
  medium: "secondary",
  high: "default",
  urgent: "destructive",
};

// Shared with the analytics status bars and the ticket-health chart so a
// status always renders as the same colour everywhere it appears.
export const STATUS_DOT_COLORS: Record<TicketStatus, string> = {
  new: "bg-info",
  pending_review: "bg-warning",
  approved: "bg-success",
  escalated: "bg-destructive",
  resolved: "bg-muted-foreground",
  waiting_on_customer: "bg-chart-4",
  triaged_out: "bg-muted-foreground/50",
};

export const PRIORITIES = Object.keys(PRIORITY_LABELS) as TicketPriority[];
