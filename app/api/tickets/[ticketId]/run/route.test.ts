import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { ticketMessages, tickets, workflowRuns, workflowSettings } from "@/lib/db/schema";
import { getBoss, stopBoss } from "@/lib/jobs/boss";
import { QUEUES } from "@/lib/jobs/queues";
import { addInboundMessage, createTestTicket } from "@/lib/test-helpers/tickets";
import { createTestUser } from "@/lib/test-helpers/users";
import { claimWorkflowRun } from "@/lib/workflow/claim-run";
import { resumeWorkflowRun, startWorkflowRun } from "@/lib/workflow/run";
import { getPendingApproval } from "@/lib/workflow/approvals";
import { ingestMessage } from "@/lib/ingestion/ingest-message";
import { POST as approve } from "../approvals/[approvalId]/route";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), chat: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/jobs/after-response", () => ({ drainAfterResponse: vi.fn() }));
vi.mock("@/lib/workflow/run-agent", () => ({ runAgent: mocks.chat }));
vi.mock("@/lib/kb/retrieve", () => ({ searchKnowledgeBase: async () => [] }));

function call(ticketId: string, retry = false) {
  return POST(new Request("http://localhost/run", {
    method: "POST",
    body: retry ? JSON.stringify({ action: "retry" }) : undefined,
  }), { params: Promise.resolve({ ticketId }) });
}

describe("ticket workflow ledger", () => {
  let ticketId: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    const userId = await createTestUser();
    mocks.getSession.mockResolvedValue({ user: { id: userId, role: "admin" } });
    await db.update(workflowSettings).set({ isEnabled: true, requireApproval: true });
    ticketId = await createTestTicket({});
    mocks.chat.mockImplementation(async ({ schemaName }) => schemaName === "triage"
      ? { isGenuine: true, reason: "Support request", category: "technical", priority: "high", confidence: 0.95 }
      : { action: "escalate", reason: "Needs follow-up", confidence: 0.9 });
  });
  afterEach(async () => {
    const boss = await getBoss();
    const runs = await boss.findJobs(QUEUES.workflowRun, { data: { ticketId } });
    for (const job of runs) await boss.deleteJob(QUEUES.workflowRun, job.id);
    await db.delete(tickets).where(eq(tickets.id, ticketId));
  });
  afterAll(stopBoss);

  it("rejects a non-admin, an unknown ticket, and a ticket without an inbound message", async () => {
    expect((await call(crypto.randomUUID())).status).toBe(404);
    const empty = await call(ticketId);
    expect(empty.status).toBe(409);
    expect(await empty.json()).toMatchObject({ code: "no_inbound" });
    mocks.getSession.mockResolvedValueOnce({ user: { id: "agent-1", role: "agent" } });
    expect((await call(ticketId)).status).toBe(403);
  });

  it("claims and enqueues once even when concurrent callers try the same inbound", async () => {
    await addInboundMessage(ticketId, "Please help.");
    const claims = await Promise.all([claimWorkflowRun(ticketId, "manual"), claimWorkflowRun(ticketId, "manual")]);
    expect(claims.map(({ code }) => code).sort()).toEqual(["claimed", "in_progress"]);
    const [row] = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, ticketId));
    const jobs = await (await getBoss()).findJobs(QUEUES.workflowRun, { data: { ticketId } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ singletonKey: row.id, data: { runId: row.id } });
  });

  it("completes an escalated email once and allows a new customer reply to run", async () => {
    await addInboundMessage(ticketId, "Please help.");
    expect((await call(ticketId)).status).toBe(200);
    const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, ticketId));
    await startWorkflowRun(ticketId, run.id, run.jobId!, false);
    await startWorkflowRun(ticketId, run.id, run.jobId!, false);
    const [waiting] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id));
    expect(waiting.status).toBe("waiting_review");
    expect(mocks.chat).toHaveBeenCalledTimes(2);
    const review = await getPendingApproval(ticketId);
    expect(review?.kind).toBe("escalate");
    const approvalId = review!.id;
    const decide = () => approve(new Request("http://localhost/review", {
      method: "POST", body: JSON.stringify({ decision: "approve" }),
    }), { params: Promise.resolve({ ticketId, approvalId }) });
    const decisions = await Promise.all([decide(), decide()]);
    expect(decisions.map(({ status }) => status).sort()).toEqual([200, 409]);

    const boss = await getBoss();
    try {
      const jobs = await boss.findJobs(QUEUES.workflowResume, { data: { approvalId } });
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({ singletonKey: approvalId });
      await Promise.all([resumeWorkflowRun(approvalId, false), resumeWorkflowRun(approvalId, false)]);
      expect(await getPendingApproval(ticketId)).toBeNull();
      const [finished] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id));
      expect(finished.status).toBe("completed");
      const [ticket] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
      expect(ticket.status).toBe("escalated");
      const repeat = await call(ticketId);
      expect(repeat.status).toBe(409);
      expect(await repeat.json()).toMatchObject({ code: "already_processed" });
      const messages = await db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, ticketId));
      expect(messages).toHaveLength(1);
      await addInboundMessage(ticketId, "More information.");
      expect((await call(ticketId)).status).toBe(200);
      expect(await call(ticketId, true)).toMatchObject({ status: 409 });
    } finally {
      await boss.deleteJob(QUEUES.workflowResume, approvalId);
    }
  });

  it("allows retry only after exhaustion and reuses the run row", async () => {
    await addInboundMessage(ticketId, "Please help.");
    const early = await call(ticketId, true);
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ code: "not_failed" });
    expect((await call(ticketId)).status).toBe(200);
    const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, ticketId));
    const respond = mocks.chat.getMockImplementation()!;
    mocks.chat.mockRejectedValue(new Error("Temporary workflow failure."));
    await expect(startWorkflowRun(ticketId, run.id, run.jobId!, false)).rejects.toThrow("Temporary workflow failure.");
    expect((await call(ticketId, true)).status).toBe(409);
    const [running] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id));
    expect(running).toMatchObject({ status: "running", finishedAt: null });
    await expect(startWorkflowRun(ticketId, run.id, run.jobId!, true)).rejects.toThrow("Temporary workflow failure.");
    const [failed] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id));
    expect(failed).toMatchObject({ status: "failed", error: "Temporary workflow failure.", finishedAt: expect.any(Date) });
    const retry = await call(ticketId, true);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ runId: run.id });
    const rows = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, ticketId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "queued", trigger: "retry", error: null });
    expect(rows[0].jobId).not.toBe(run.jobId);
    mocks.chat.mockImplementation(respond);
    await startWorkflowRun(ticketId, run.id, rows[0].jobId!, false);
    expect((await getPendingApproval(ticketId))?.kind).toBe("escalate");
  });

  it("queues the latest inbound after an older in-flight run reaches a review", async () => {
    const oldInboundId = await addInboundMessage(ticketId, "Original message.");
    const claimed = await claimWorkflowRun(ticketId, "manual");
    if (claimed.code !== "claimed") throw new Error("Expected the first workflow claim.");
    const { run } = claimed;
    const atTriage = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const respond = mocks.chat.getMockImplementation()!;
    mocks.chat.mockImplementationOnce(async (input) => {
      atTriage.resolve();
      await release.promise;
      return respond(input);
    });

    const worker = startWorkflowRun(ticketId, run.id, run.jobId!, false);
    try {
      await Promise.race([atTriage.promise, worker]);
      const [ticket] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
      expect(await ingestMessage(ticket.mailboxConnectionId, {
        providerMessageId: crypto.randomUUID(),
        providerThreadId: ticket.providerThreadId,
        senderEmail: ticket.requesterEmail,
        subject: ticket.subject,
        bodyText: "A newer message arrived.",
        sentAt: new Date(Date.now() + 1000),
        attachments: [],
      })).toBe(true);
      const rows = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, ticketId));
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("running");
    } finally {
      release.resolve();
      await worker;
    }
    expect(await getPendingApproval(ticketId)).toBeNull();
    const rows = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, ticketId));
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.inboundMessageId === oldInboundId)).toMatchObject({
      status: "completed", error: "customer replied",
    });
    expect(rows.find((row) => row.inboundMessageId !== oldInboundId)).toMatchObject({
      status: "queued", trigger: "customer_reply",
    });
  });

  it("enqueues only once when ingestion and a manual run race", async () => {
    const [ticket] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
    const [ingested, manual] = await Promise.all([
      ingestMessage(ticket.mailboxConnectionId, {
        providerMessageId: crypto.randomUUID(),
        providerThreadId: ticket.providerThreadId,
        senderEmail: ticket.requesterEmail,
        subject: ticket.subject,
        bodyText: "New customer reply.",
        sentAt: new Date(),
        attachments: [],
      }),
      call(ticketId),
    ]);
    expect(ingested).toBe(true);
    expect(manual.status).toBe(409);
    const rows = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, ticketId));
    expect(rows).toHaveLength(1);
    const jobs = await (await getBoss()).findJobs(QUEUES.workflowRun, { data: { ticketId } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toMatchObject({ runId: rows[0].id });
  });
});
