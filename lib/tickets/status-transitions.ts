import type { TicketStatus } from "./labels";

const TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  new: ["pending_review", "approved", "escalated", "waiting_on_customer", "resolved", "triaged_out"],
  pending_review: ["new", "approved", "escalated", "waiting_on_customer", "resolved", "triaged_out"],
  approved: ["new", "pending_review", "escalated", "waiting_on_customer", "resolved", "triaged_out"],
  escalated: ["new", "pending_review", "approved", "waiting_on_customer", "resolved", "triaged_out"],
  waiting_on_customer: ["new", "pending_review", "approved", "escalated", "resolved", "triaged_out"],
  resolved: ["new"],
  triaged_out: ["new"],
};

export function allowedTicketStatuses(status: TicketStatus) {
  return TRANSITIONS[status];
}

export function isClosingStatus(status: TicketStatus) {
  return status === "resolved" || status === "triaged_out";
}
