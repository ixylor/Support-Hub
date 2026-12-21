import { supersedePendingApprovals } from "@/lib/workflow/approvals";
import { getReplyBlockReason } from "@/lib/workflow/run-availability";
import type { TicketStatus } from "./labels";
import type { TicketTransaction } from "./locks";
import { allowedTicketStatuses, isClosingStatus } from "./status-transitions";

// The caller holds the ticket lock and applies the status in this transaction.
export async function prepareStatusChange(
  tx: TicketTransaction, ticketId: string, current: TicketStatus, target: TicketStatus,
) {
  if (current === target) return "The ticket already has that status.";
  if (!allowedTicketStatuses(current).includes(target)) return "That ticket status change is not allowed.";
  const blocked = await getReplyBlockReason(ticketId, tx);
  if (blocked) return blocked;
  if (isClosingStatus(target)) await supersedePendingApprovals(ticketId, "ticket closed", tx);
}
