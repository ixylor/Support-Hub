import { eq, sql } from "drizzle-orm";
import { fromDrizzle } from "pg-boss";
import { lockDb } from "@/lib/db/client";
import { workflowRuns } from "@/lib/db/schema";
import { enqueue } from "@/lib/jobs/boss";
import { QUEUES } from "@/lib/jobs/queues";
import { lockReplyDelivery, lockTicket, type TicketTransaction } from "@/lib/tickets/locks";
import { getActiveRun, getLatestInbound, getRunForInbound, hasReplySince, hasReview } from "./run-availability";

type Run = typeof workflowRuns.$inferSelect;
type ClaimResult =
  | { code: "claimed"; run: Run }
  | { code: "already_processed" | "in_progress" | "no_inbound" | "not_failed" | "not_found" };

export async function claimWorkflowRun(
  ticketId: string,
  trigger: Run["trigger"],
  transaction?: TicketTransaction,
): Promise<ClaimResult> {
  const claim = async (tx: TicketTransaction): Promise<ClaimResult> => {
    await lockReplyDelivery(tx, ticketId);
    if (!await lockTicket(tx, ticketId)) return { code: "not_found" };

    const inbound = await getLatestInbound(ticketId, tx);
    if (!inbound) return { code: "no_inbound" };
    if (await getActiveRun(ticketId, tx) || await hasReview(ticketId, "pending", tx) || await hasReview(ticketId, "decided", tx)) {
      return { code: "in_progress" };
    }

    const previous = await getRunForInbound(ticketId, inbound.id, tx);
    const jobId = crypto.randomUUID();
    let run: Run;
    if (trigger === "retry") {
      if (previous?.status !== "failed") return { code: "not_failed" };
      [run] = await tx.update(workflowRuns).set({
        trigger, jobId, status: "queued", error: null, createdAt: new Date(), startedAt: null, finishedAt: null,
      }).where(eq(workflowRuns.id, previous.id)).returning();
    } else {
      if (previous || (trigger === "manual" && await hasReplySince(ticketId, inbound.sentAt, tx))) return { code: "already_processed" };
      [run] = await tx.insert(workflowRuns).values({ ticketId, inboundMessageId: inbound.id, trigger, jobId }).returning();
    }

    await enqueue(QUEUES.workflowRun, { ticketId, trigger, runId: run.id }, fromDrizzle(tx, sql), {
      id: jobId, singletonKey: run.id,
    });
    return { code: "claimed", run };
  };

  return transaction ? claim(transaction) : lockDb.transaction(claim);
}
