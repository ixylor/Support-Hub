import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { user } from "@/lib/auth/schema";
import { db } from "@/lib/db/client";
import { agents, kbChunks, kbEntries, llmLogs, ticketApprovals } from "@/lib/db/schema";
import { describeAgentResponse } from "./describe-agent-response";
import { REPLY_IMPROVEMENT_PREFIX } from "@/lib/mail/reply-improvement-thread";

export interface TimelineEntry {
  id: string;
  at: Date;
  kind: "agent" | "approval";
  label: string;
  status: "completed" | "pending" | "approved" | "rejected" | "superseded" | "auto_approved" | "overridden" | "taken_over";
  outcome?: string;
  detail: string;
}

export interface ApprovalCitation {
  chunkId: string;
  entryId: string;
  title: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function citedChunkIds(proposal: unknown): string[] {
  if (!proposal || typeof proposal !== "object" || !("citedChunkIds" in proposal)) return [];
  const ids = (proposal as { citedChunkIds?: unknown }).citedChunkIds;
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id)))];
}

export async function getApprovalCitations(proposal: unknown): Promise<ApprovalCitation[]> {
  const ids = citedChunkIds(proposal);
  if (ids.length === 0) return [];

  const rows = await db
    .select({
      chunkId: kbChunks.id,
      entryId: kbEntries.id,
      title: kbEntries.title,
    })
    .from(kbChunks)
    .innerJoin(kbEntries, eq(kbEntries.id, kbChunks.kbEntryId))
    .where(inArray(kbChunks.id, ids));

  const byId = new Map(rows.map((row) => [row.chunkId, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

type Review = Pick<typeof ticketApprovals.$inferSelect, "status" | "decision" | "feedback" | "editedBody" | "autoApprovedReason">;

export function reviewOutcome(review: Review, reviewer: string | null): Pick<TimelineEntry, "status" | "outcome" | "detail"> {
  const by = reviewer ? ` by ${reviewer}` : "";
  if (review.autoApprovedReason) {
    return { status: "auto_approved", outcome: "Automatically approved", detail: "Approved by workflow settings." };
  }
  switch (review.decision) {
    case "approve":
      return { status: "approved", outcome: `Approved${by}`, detail: "" };
    case "edit":
      return { status: "approved", outcome: `Edited and approved${by}`, detail: review.editedBody ?? "" };
    case "reject_feedback":
      return { status: "rejected", outcome: review.feedback ? `Rejected: ${review.feedback}` : "Rejected", detail: reviewer ? `Reviewed by ${reviewer}` : "" };
    case "override":
      return { status: "overridden", outcome: `Overridden${by}`, detail: "" };
    case "take_over":
      return { status: "taken_over", outcome: `Taken over${by}`, detail: "" };
    default:
      return review.status === "pending"
        ? { status: "pending", outcome: "Waiting for review", detail: "" }
        : { status: "superseded", outcome: "Superseded", detail: "This review was replaced before a decision was recorded." };
  }
}

export async function getRunTimeline(ticketId: string): Promise<TimelineEntry[]> {
  const [calls, approvals] = await Promise.all([
    db
      .select({
        id: llmLogs.id,
        at: llmLogs.createdAt,
        name: agents.name,
        response: llmLogs.response,
      })
      .from(llmLogs)
      .leftJoin(agents, eq(agents.id, llmLogs.agentId))
      .where(and(eq(llmLogs.ticketId, ticketId),
        sql`not coalesce(starts_with(${llmLogs.graphThreadId}, ${REPLY_IMPROVEMENT_PREFIX}), false)`))
      .orderBy(asc(llmLogs.createdAt)),
    db
      .select({ approval: ticketApprovals, reviewer: user.name })
      .from(ticketApprovals)
      .leftJoin(user, eq(user.id, ticketApprovals.decidedByUserId))
      .where(eq(ticketApprovals.ticketId, ticketId))
      .orderBy(asc(ticketApprovals.createdAt)),
  ]);

  const entries: TimelineEntry[] = [
    ...calls.map((call) => ({
      id: call.id,
      at: call.at,
      kind: "agent" as const,
      label: call.name ?? "Agent",
      status: "completed" as const,
      ...describeAgentResponse(call.response),
    })),
    ...approvals.map(({ approval, reviewer }) => ({
      id: approval.id,
      at: approval.decidedAt ?? approval.createdAt,
      kind: "approval" as const,
      label: approval.kind,
      ...reviewOutcome(approval, reviewer),
    })),
  ];

  return entries.sort((left, right) => left.at.getTime() - right.at.getTime());
}
