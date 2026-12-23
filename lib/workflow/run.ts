import { Command } from "@langchain/langgraph";
import { validateReplyRecipients } from "@/lib/mail/recipients";
import { and, eq, sql } from "drizzle-orm";
import { azureChatClient } from "@/lib/ai/chat";
import { db, lockDb } from "@/lib/db/client";
import { ticketApprovals, tickets, workflowRuns } from "@/lib/db/schema";
import { lockReplyDelivery, lockTicket } from "@/lib/tickets/locks";
import { claimWorkflowRun } from "./claim-run";
import { supersedePendingApprovals } from "./approvals";
import { compileWorkflowGraph } from "./graph";
import { getWorkflowSettings } from "./settings";
import { getActiveRun, getLatestInbound, workflowThreadId } from "./run-availability";

type Run = typeof workflowRuns.$inferSelect;
type Approval = typeof ticketApprovals.$inferSelect;

async function invoke(ticketId: string, thread: string, inboundId?: string, approval?: Approval) {
  const compiled = await compileWorkflowGraph({ chat: azureChatClient });
  const config = { configurable: { thread_id: thread }, durability: "sync" } as const;
  const saved = await compiled.getState(config);

  if (saved.values?.pendingApproval?.id && saved.next.length) {
    const [decision] = approval?.id === saved.values.pendingApproval.id
      ? [approval]
      : await db.select().from(ticketApprovals).where(eq(ticketApprovals.id, saved.values.pendingApproval.id));
    if (decision?.decision && !decision.autoApprovedReason) {
      const { decision: verdict, editedBody, feedback, overrideAction, proposal } = decision;
      const editedBodyHtml = verdict === "edit" && proposal && typeof proposal === "object" &&
        "editedBodyHtml" in proposal && typeof proposal.editedBodyHtml === "string" ? proposal.editedBodyHtml : undefined;
      const recipients = validateReplyRecipients((proposal as { recipients?: unknown } | null)?.recipients);
      await compiled.invoke(new Command({ resume: {
        decision: verdict, editedBody, feedback, overrideAction,
        ...(recipients && { recipients }),
        ...(editedBodyHtml !== undefined && { editedBodyHtml }),
      } }), config);
      return;
    }
    if (inboundId && decision?.status === "superseded" && !decision.decision) {
      // The last attempt failed between creating the review and suspending.
      await db.transaction(async (tx) => {
        await lockTicket(tx, ticketId);
        await tx.update(ticketApprovals).set({ status: "pending" }).where(eq(ticketApprovals.id, decision.id));
        await tx.update(tickets).set({ status: "pending_review" }).where(eq(tickets.id, ticketId));
      });
    }
  }

  if (!saved.createdAt && !approval) {
    await compiled.invoke({ ticketId, graphThreadId: thread, inboundMessageId: inboundId }, config);
  } else if (saved.next.length) {
    await compiled.invoke(null, config);
  }
}

async function finish(ticketId: string, run?: Run, approval?: Approval, error?: string) {
  await db.transaction(async (tx) => {
    await lockReplyDelivery(tx, ticketId);
    if (!await lockTicket(tx, ticketId)) return;
    if (approval) {
      await tx.update(ticketApprovals).set({ status: "superseded" }).where(and(
        eq(ticketApprovals.id, approval.id), eq(ticketApprovals.status, "decided"),
      ));
    }

    const latest = await getLatestInbound(ticketId, tx);
    const newerInbound = run && latest && latest.id !== run.inboundMessageId;
    if (error || newerInbound) {
      await supersedePendingApprovals(ticketId, error ?? "customer replied", tx);
    }

    if (run) {
      const pending = !error && !newerInbound && await tx.select({ id: ticketApprovals.id }).from(ticketApprovals)
        .where(and(eq(ticketApprovals.graphThreadId, workflowThreadId(ticketId, run.inboundMessageId)),
          eq(ticketApprovals.status, "pending"))).limit(1);
      const status = error ? "failed" : pending && pending.length ? "waiting_review" : "completed";
      await tx.update(workflowRuns).set({
        status, error: error ?? (newerInbound ? "customer replied" : null),
        finishedAt: status === "waiting_review" ? null : new Date(),
      }).where(eq(workflowRuns.id, run.id));
    }

    if (newerInbound) {
      await tx.update(tickets).set({ status: "new" }).where(eq(tickets.id, ticketId));
      await claimWorkflowRun(ticketId, "customer_reply", tx);
    } else if (error) {
      await tx.update(tickets).set({ status: "escalated" }).where(eq(tickets.id, ticketId));
    } else if (approval && !run) {
      await claimWorkflowRun(ticketId, "customer_reply", tx);
    }
  });
}

async function withRunLock(ticketId: string, work: () => Promise<void>) {
  // The lock spans checkpoint execution. Lifecycle writes use separate short transactions
  // so other requests can see that the run is active while the graph is working.
  await lockDb.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"workflow:" + ticketId.toLowerCase()}, 0))`);
    await work();
  });
}

export async function startWorkflowRun(ticketId: string, runId: string, jobId: string, lastAttempt: boolean) {
  if (!runId) return; // Jobs from before the ledger were covered by the migration.
  await withRunLock(ticketId, async () => {
    const run = await db.transaction(async (tx) => {
      if (!await lockTicket(tx, ticketId)) return;
      const active = await getActiveRun(ticketId, tx);
      if (active?.id !== runId || active.jobId !== jobId || active.status === "waiting_review") return;
      await tx.update(workflowRuns).set({ status: "running", startedAt: active.startedAt ?? new Date() })
        .where(eq(workflowRuns.id, runId));
      return active;
    });
    if (!run) return;

    try {
      if ((await getWorkflowSettings()).isEnabled) {
        await invoke(ticketId, workflowThreadId(ticketId, run.inboundMessageId), run.inboundMessageId);
      }
      await finish(ticketId, run);
    } catch (error) {
      if (lastAttempt) await finish(ticketId, run, undefined, failureMessage(error));
      throw error;
    }
  });
}

async function withDecidedApproval(approvalId: string, work: (approval: Approval, run?: Run) => Promise<void>) {
  const [target] = await db.select({ ticketId: ticketApprovals.ticketId }).from(ticketApprovals)
    .where(eq(ticketApprovals.id, approvalId));
  if (!target) return;
  const { ticketId } = target;
  await withRunLock(ticketId, async () => {
    const execution = await db.transaction(async (tx) => {
      if (!await lockTicket(tx, ticketId)) return;
      const [approval] = await tx.select().from(ticketApprovals).where(eq(ticketApprovals.id, approvalId));
      if (approval?.status !== "decided" || !approval.decision || approval.autoApprovedReason) return;
      const run = await getActiveRun(ticketId, tx);
      if (run && (run.status !== "running" || run.jobId !== approval.id || approval.graphThreadId !== workflowThreadId(ticketId, run.inboundMessageId))) return;
      return { approval, run };
    });
    if (!execution) return;
    await work(execution.approval, execution.run);
  });
}

export async function resumeWorkflowRun(approvalId: string, lastAttempt: boolean) {
  await withDecidedApproval(approvalId, async (approval, run) => {
    const { ticketId } = approval;
    try {
      await invoke(ticketId, approval.graphThreadId, run?.inboundMessageId, approval);
      await finish(ticketId, run, approval);
    } catch (error) {
      if (lastAttempt) await finish(ticketId, run, approval, failureMessage(error));
      throw error;
    }
  });
}

// A worker can disappear before its catch block runs. The queue emits a
// dead-letter job when that happens on the last attempt.
export async function failExpiredWorkflowRun(ticketId: string, runId: string, sourceId: string) {
  await withRunLock(ticketId, async () => {
    const run = await getActiveRun(ticketId);
    if (run?.id === runId && run.jobId === sourceId && run.status !== "waiting_review") {
      await finish(ticketId, run, undefined, "The workflow job exhausted its attempts.");
    }
  });
}

export async function failExpiredWorkflowResume(approvalId: string) {
  await withDecidedApproval(approvalId, (approval, run) =>
    finish(approval.ticketId, run, approval, "The review job exhausted its attempts."));
}

function failureMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : "The workflow run failed.";
}
