import { Command } from "@langchain/langgraph";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { ticketApprovals, tickets, workflowRuns, workflowSettings } from "@/lib/db/schema";
import { addInboundMessage, createTestTicket } from "@/lib/test-helpers/tickets";
import { failExpiredWorkflowRun, resumeWorkflowRun, startWorkflowRun } from "./run";
import { decideApproval } from "./approvals";
import { createTestUser } from "@/lib/test-helpers/users";

const invoke = vi.fn();
const getState = vi.fn();
vi.mock("./graph", () => ({
  compileWorkflowGraph: async () => ({ invoke, getState }),
}));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: vi.fn(), QUEUES: { workflowRun: "workflow.run" } }));

describe("workflow run jobs", () => {
  let ticketId: string;
  let inboundMessageId: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    getState.mockResolvedValue({ values: {}, next: [] });
    await db.update(workflowSettings).set({ isEnabled: true });
    ticketId = await createTestTicket({});
    inboundMessageId = await addInboundMessage(ticketId, "Please help.");
  });

  afterEach(async () => {
    await db.delete(tickets).where(eq(tickets.id, ticketId));
  });

  async function queuedRun() {
    const [row] = await db.insert(workflowRuns).values({
      ticketId, inboundMessageId, trigger: "manual", jobId: crypto.randomUUID(),
    }).returning();
    return row;
  }

  async function approval(status: "pending" | "decided" | "superseded") {
    const [row] = await db.insert(ticketApprovals).values({
      ticketId, graphThreadId: `ticket:${ticketId}`, kind: "send_email",
      proposal: { body: "Draft" }, confidence: "0.9", status,
      decision: status === "decided" ? "edit" : null, editedBody: "Reviewed reply",
    }).returning();
    return row;
  }

  it("starts a run on its inbound checkpoint and ignores stale queue deliveries", async () => {
    const row = await queuedRun();
    await startWorkflowRun(ticketId, row.id, crypto.randomUUID(), false);
    expect(invoke).not.toHaveBeenCalled();
    await startWorkflowRun(ticketId, row.id, row.jobId!, false);
    await startWorkflowRun(ticketId, row.id, row.jobId!, false);
    const graphThreadId = `ticket:${ticketId}:inbound:${inboundMessageId}`;
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      { ticketId, graphThreadId, inboundMessageId },
      expect.objectContaining({ configurable: { thread_id: graphThreadId } }),
    );
  });

  it("marks a lost final attempt failed without affecting a different job", async () => {
    const row = await queuedRun();
    await failExpiredWorkflowRun(ticketId, row.id, crypto.randomUUID());
    const [queued] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, row.id));
    expect(queued.status).toBe("queued");
    await failExpiredWorkflowRun(ticketId, row.id, row.jobId!);
    const [failed] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, row.id));
    expect(failed).toMatchObject({ status: "failed", finishedAt: expect.any(Date) });
  });

  it("does not invoke the graph when the master switch is off", async () => {
    await db.update(workflowSettings).set({ isEnabled: false });
    const row = await queuedRun();
    await startWorkflowRun(ticketId, row.id, row.jobId!, false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("serializes duplicate resume jobs on the original approval thread", async () => {
    const row = await approval("decided");
    getState.mockResolvedValue({ values: { pendingApproval: { id: row.id } }, next: ["gate_send_await"] });
    await Promise.all([resumeWorkflowRun(row.id, false), resumeWorkflowRun(row.id, false)]);
    expect(invoke).toHaveBeenCalledTimes(1);
    const [input, config] = invoke.mock.calls[0];
    expect(input).toBeInstanceOf(Command);
    expect(input).toMatchObject({
      resume: { decision: "edit", editedBody: "Reviewed reply", feedback: null, overrideAction: null },
    });
    expect(config.configurable.thread_id).toBe(row.graphThreadId);
    const [consumed] = await db.select().from(ticketApprovals).where(eq(ticketApprovals.id, row.id));
    expect(consumed.status).toBe("superseded");
  });

  it("reuses the recorded HTML when a formatted approval resume is retried", async () => {
    const row = await approval("pending");
    const editedBodyHtml = '<p><strong>Reviewed reply</strong></p>';
    await decideApproval(row.id, {
      decision: "edit", editedBody: "Reviewed reply", editedBodyHtml, feedback: null, overrideAction: null,
    }, await createTestUser());
    getState.mockResolvedValue({ values: { pendingApproval: { id: row.id } }, next: ["gate_send_await"] });
    invoke.mockRejectedValueOnce(new Error("Interrupted resume"));
    await expect(resumeWorkflowRun(row.id, false)).rejects.toThrow("Interrupted resume");
    await resumeWorkflowRun(row.id, false);
    const [saved] = await db.select().from(ticketApprovals).where(eq(ticketApprovals.id, row.id));
    expect(saved.proposal).toEqual({ body: "Draft", editedBodyHtml });
    expect(invoke.mock.calls.map(([input]) => input.resume)).toEqual(Array.from({ length: 2 }, () => ({
      decision: "edit", editedBody: "Reviewed reply", editedBodyHtml, feedback: null, overrideAction: null,
    })));
  });

  it("replays changed recipients without marking the reply as edited", async () => {
    const row = await approval("pending");
    const recipients = { to: [{ address: "another@example.test" }], cc: [{ address: "copy@example.test" }] };
    const verdict = { decision: "approve" as const, editedBody: null, feedback: null, overrideAction: null, recipients };
    await decideApproval(row.id, verdict, await createTestUser());
    const [saved] = await db.select().from(ticketApprovals).where(eq(ticketApprovals.id, row.id));
    expect(saved).toMatchObject({ decision: "approve", editedBody: null, proposal: { recipients } });
    getState.mockResolvedValue({ values: { pendingApproval: { id: row.id } }, next: ["gate_send_await"] });
    await resumeWorkflowRun(row.id, true);
    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ resume: verdict }), expect.anything());
  });

  it("does not resume pending, superseded, and missing approvals", async () => {
    const pending = await approval("pending");
    const superseded = await approval("superseded");
    await resumeWorkflowRun(pending.id, false);
    await resumeWorkflowRun(superseded.id, false);
    await resumeWorkflowRun(crypto.randomUUID(), false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not replay a prior decision after the checkpoint has advanced", async () => {
    const row = await approval("decided");
    getState.mockResolvedValue({ values: { pendingApproval: null }, next: ["gate_close_begin"], createdAt: "2026-12-21" });
    await resumeWorkflowRun(row.id, false);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(null, expect.any(Object));
  });
});
