import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { agents, kbChunks, kbEntries, llmLogs, ticketApprovals, tickets } from "@/lib/db/schema";
import { createTestUser } from "@/lib/test-helpers/users";
import { user } from "@/lib/auth/schema";
import { createTestTicket } from "@/lib/test-helpers/tickets";
import { getApprovalCitations, getRunTimeline, reviewOutcome } from "./timeline";

describe("workflow timeline", () => {
  let ticketId: string;
  let entryIds: string[] = [];

  beforeEach(async () => {
    ticketId = await createTestTicket({});
    entryIds = [];
  });

  afterEach(async () => {
    await db.delete(ticketApprovals).where(eq(ticketApprovals.ticketId, ticketId));
    await db.delete(llmLogs).where(eq(llmLogs.ticketId, ticketId));
    await db.delete(tickets).where(eq(tickets.id, ticketId));
    for (const entryId of entryIds) {
      await db.delete(kbChunks).where(eq(kbChunks.kbEntryId, entryId));
      await db.delete(kbEntries).where(eq(kbEntries.id, entryId));
    }
  });

  it("combines agent calls and approvals in chronological order", async () => {
    const [agent] = await db.select({ id: agents.id }).from(agents).limit(1);
    await db.insert(ticketApprovals).values({
      ticketId,
      graphThreadId: `timeline:${ticketId}`,
      kind: "send_email",
      proposal: { body: "Draft" },
      confidence: "0.8",
      createdAt: new Date("2026-09-21T10:00:00Z"),
    });
    await db.insert(llmLogs).values({
      ticketId,
      agentId: agent.id,
      graphThreadId: `timeline:${ticketId}`,
      prompt: "Prompt",
      response: '{"body":"Draft"}',
      model: "gpt-test",
      createdAt: new Date("2026-09-21T09:00:00Z"),
    });

    const entries = await getRunTimeline(ticketId);

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      kind: "agent",
      status: "completed",
      outcome: "Wrote a message",
      detail: "Draft",
    });
    expect(entries[1]).toMatchObject({
      kind: "approval",
      label: "send_email",
      status: "pending",
      outcome: "Waiting for review",
    });
  });

  it("exposes a stable status for completed review events", async () => {
    const reviewerId = await createTestUser();
    const [reviewer] = await db.select({ name: user.name }).from(user).where(eq(user.id, reviewerId));
    await db.insert(ticketApprovals).values({
      ticketId,
      graphThreadId: `timeline:${ticketId}:decided`,
      kind: "send_email",
      proposal: { body: "Draft" },
      confidence: "0.8",
      status: "superseded",
      decision: "approve",
      decidedByUserId: reviewerId,
      decidedAt: new Date("2026-09-21T10:05:00Z"),
    });

    const [entry] = await getRunTimeline(ticketId);

    expect(entry).toMatchObject({
      kind: "approval",
      id: expect.any(String),
      status: "approved",
      outcome: `Approved by ${reviewer.name}`,
    });
  });

  it.each([
    ["edit", "approved", "Edited and approved by Sam"],
    ["reject_feedback", "rejected", "Rejected: Wrong product"],
    ["override", "overridden", "Overridden by Sam"],
    ["take_over", "taken_over", "Taken over by Sam"],
    [null, "superseded", "Superseded"],
  ] as const)("shows the human outcome for %s on consumed records", (decision, status, outcome) => {
    expect(reviewOutcome({
      decision, status: "superseded", feedback: "Wrong product", editedBody: "Updated", autoApprovedReason: null,
    }, "Sam")).toMatchObject({ status, outcome });
  });

  it("resolves cited chunk titles and ignores malformed ids", async () => {
    const [entry] = await db
      .insert(kbEntries)
      .values({ title: "Password reset", sourceType: "article", content: "Reset instructions", status: "ready" })
      .returning({ id: kbEntries.id });
    entryIds.push(entry.id);
    const [chunk] = await db
      .insert(kbChunks)
      .values({ kbEntryId: entry.id, chunkIndex: 0, chunkText: "Reset instructions" })
      .returning({ id: kbChunks.id });

    await expect(
      getApprovalCitations({ citedChunkIds: [chunk.id, "not-a-uuid"] })
    ).resolves.toEqual([{ chunkId: chunk.id, entryId: entry.id, title: "Password reset" }]);
    await expect(getApprovalCitations({ citedChunkIds: "not-an-array" })).resolves.toEqual([]);
  });
});
