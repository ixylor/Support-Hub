import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { ticketApprovals, ticketMessages, ticketSendAttempts, workflowRuns } from "@/lib/db/schema";
import { isDraftInFlight } from "@/lib/tickets/locks";

export const RUN_REASONS = {
  already_processed: "This email has already been processed. The workflow runs again when the customer replies.",
  in_progress: "The workflow is already running or waiting for your review.",
  no_inbound: "Wait for a customer email before running the workflow.",
  not_failed: "Only a failed workflow for the latest customer email can be retried.",
} as const;

export const REPLY_BUSY = "The workflow is drafting a reply right now; wait for the review or reject it first.";
export const DRAFT_BUSY = "A draft is already being generated.";

type Reader = Pick<typeof db, "select">;
type Run = typeof workflowRuns.$inferSelect;

export function workflowThreadId(ticketId: string, inboundMessageId: string) {
  return `ticket:${ticketId}:inbound:${inboundMessageId}`;
}

export async function getLatestInbound(ticketId: string, reader: Reader = db) {
  const [inbound] = await reader.select({ id: ticketMessages.id, sentAt: ticketMessages.sentAt })
    .from(ticketMessages)
    .where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.direction, "inbound")))
    .orderBy(desc(ticketMessages.sentAt), desc(ticketMessages.id)).limit(1);
  return inbound;
}

export async function getRunForInbound(ticketId: string, inboundId: string, reader: Reader): Promise<Run | undefined> {
  const [run] = await reader.select().from(workflowRuns)
    .where(and(eq(workflowRuns.ticketId, ticketId), eq(workflowRuns.inboundMessageId, inboundId)));
  return run;
}

export async function getActiveRun(ticketId: string, reader: Reader = db): Promise<Run | undefined> {
  const [run] = await reader.select().from(workflowRuns)
    .where(and(eq(workflowRuns.ticketId, ticketId), inArray(workflowRuns.status, ["queued", "running", "waiting_review"])));
  return run;
}

export async function hasReview(ticketId: string, status: "pending" | "decided", reader: Reader) {
  const [review] = await reader.select({ id: ticketApprovals.id }).from(ticketApprovals).where(and(
    eq(ticketApprovals.ticketId, ticketId), eq(ticketApprovals.status, status), isNull(ticketApprovals.autoApprovedReason),
  )).limit(1);
  return Boolean(review);
}

export async function hasReplySince(ticketId: string, since: Date, reader: Reader) {
  const [outbound] = await reader.select({ id: ticketMessages.id }).from(ticketMessages).where(and(
    eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.direction, "outbound"), gte(ticketMessages.sentAt, since),
  )).limit(1);
  return Boolean(outbound);
}

export async function getReplyBlockReason(ticketId: string, reader: Reader, active?: Awaited<ReturnType<typeof getActiveRun>>) {
  const run = active ?? await getActiveRun(ticketId, reader);
  const [sendingAttempt] = await reader.select({ id: ticketSendAttempts.id }).from(ticketSendAttempts).where(and(
    eq(ticketSendAttempts.ticketId, ticketId), eq(ticketSendAttempts.status, "sending"),
  )).limit(1);
  // A run waiting on review does not block: replying or closing supersedes the pending review.
  if (run?.status === "queued" || run?.status === "running" || sendingAttempt) {
    return REPLY_BUSY;
  }
}

export async function getTicketRunAvailability(ticketId: string) {
  const [inbound, active, drafting] = await Promise.all([
    getLatestInbound(ticketId),
    getActiveRun(ticketId),
    isDraftInFlight(ticketId),
  ]);
  const latest = inbound ? await getRunForInbound(ticketId, inbound.id, db) : undefined;
  const replyReason = await getReplyBlockReason(ticketId, db, active);
  const busy = active || replyReason || await hasReview(ticketId, "pending", db);
  const retry = !busy && latest?.status === "failed";
  const runReason = busy
    ? RUN_REASONS.in_progress
    : !inbound
      ? RUN_REASONS.no_inbound
      : !retry && (latest || await hasReplySince(ticketId, inbound.sentAt, db))
        ? RUN_REASONS.already_processed
        : undefined;

  return {
    status: active?.status ?? latest?.status,
    record: active ?? latest,
    retry,
    runReason,
    replyReason,
    draftReason: drafting ? DRAFT_BUSY : replyReason,
  };
}
