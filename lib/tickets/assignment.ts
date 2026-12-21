import { desc, eq } from "drizzle-orm";
import { db, lockDb } from "@/lib/db/client";
import { ticketAssignments, tickets } from "@/lib/db/schema";
import { user } from "@/lib/auth/schema";
import { prepareStatusChange } from "./change-status";
import { lockReplyDelivery } from "./locks";
import type { CATEGORY_LABELS, TicketStatus } from "./labels";
import type { TicketPriority } from "./queries";

export type AssignTicketInput = {
  ticketId: string;
  // Omitted leaves the current assignee alone — that is what the inline
  // priority picker sends, so changing a priority can't silently reassign
  // a ticket out from under whoever holds it. Null unassigns.
  assigneeUserId?: string | null;
  // Same three-way distinction: omitted leaves the ticket's current
  // priority untouched, an explicit null clears it.
  priority?: TicketPriority | null;
  category?: keyof typeof CATEGORY_LABELS | null;
  status?: TicketStatus;
  remark?: string | null;
  assignedByUserId: string;
};

export type AssignTicketResult =
  | { ok: true }
  | { ok: false; error: "ticket_not_found" | "assignee_not_found" }
  | { ok: false; error: "status_conflict"; message: string };

// Assigns, reassigns or unassigns a ticket. The caller is responsible for
// checking that the actor is an admin — this function only enforces that
// the ticket and assignee exist.
export async function assignTicket(input: AssignTicketInput): Promise<AssignTicketResult> {
  const { ticketId, assigneeUserId, priority, category, status, remark, assignedByUserId } = input;

  return (status === undefined ? db : lockDb).transaction(async (tx): Promise<AssignTicketResult> => {
    // Locked for the transaction so a concurrent assignment can't slip
    // between this check and the update, leaving history out of step with
    // the ticket's current assignee.
    if (status !== undefined) await lockReplyDelivery(tx, ticketId);
    const [ticket] = await tx
      .select({ id: tickets.id, assignedToUserId: tickets.assignedToUserId, priority: tickets.priority, status: tickets.status })
      .from(tickets)
      .where(eq(tickets.id, ticketId))
      .for("update");
    if (!ticket) {
      return { ok: false, error: "ticket_not_found" };
    }

    // A priority-only change still gets a history row, and that row should
    // name whoever actually holds the ticket rather than claiming nobody.
    const resolvedAssigneeId =
      assigneeUserId === undefined ? ticket.assignedToUserId : assigneeUserId;

    const trimmedRemark = remark?.trim() || null;
    let writeHistory = resolvedAssigneeId !== ticket.assignedToUserId
      || (priority !== undefined && priority !== ticket.priority);
    if (!writeHistory && trimmedRemark) {
      const [last] = await tx.select().from(ticketAssignments).where(eq(ticketAssignments.ticketId, ticketId))
        .orderBy(desc(ticketAssignments.createdAt), desc(ticketAssignments.id)).limit(1);
      writeHistory = last?.remark !== trimmedRemark || last.assignedByUserId !== assignedByUserId
        || last.assignedToUserId !== resolvedAssigneeId || last.priority !== (priority ?? null);
    }
    if (!writeHistory && status === undefined && category === undefined) return { ok: true };

    if (assigneeUserId !== undefined && assigneeUserId !== null) {
      const [assignee] = await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.id, assigneeUserId));
      if (!assignee) {
        // The foreign key would catch this too, but a checked result beats
        // surfacing a raw constraint violation to the route.
        return { ok: false, error: "assignee_not_found" };
      }
    }

    if (status !== undefined) {
      const conflict = await prepareStatusChange(tx, ticketId, ticket.status, status);
      if (conflict) return { ok: false, error: "status_conflict", message: conflict };
    }

    await tx
      .update(tickets)
      .set({
        ...(assigneeUserId === undefined ? {} : { assignedToUserId: assigneeUserId }),
        ...(priority === undefined ? {} : { priority }),
        ...(category === undefined ? {} : { category }),
        ...(status === undefined ? {} : { status }),
      })
      .where(eq(tickets.id, ticketId));

    if (writeHistory) await tx.insert(ticketAssignments).values({
      ticketId,
      assignedToUserId: resolvedAssigneeId,
      assignedByUserId,
      priority: priority ?? null,
      remark: trimmedRemark,
    });

    return { ok: true };
  });
}
