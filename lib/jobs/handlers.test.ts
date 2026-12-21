import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobWithMetadata, PgBoss } from "pg-boss";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { kbEntries } from "@/lib/db/schema";
import { user } from "@/lib/auth/schema";
import { RetryableAiError } from "@/lib/ai/errors";
import * as embeddings from "@/lib/ai/embeddings";
import { getBoss, stopBoss } from "./boss";
import { QUEUES, RETRY_OPTIONS, type JobPayloads } from "./queues";
import { handleKbProcessJob, handleWorkflowFailedJob, handleWorkflowRunJob, registerHandlers } from "./handlers";

const workflowMocks = vi.hoisted(() => ({
  startWorkflowRun: vi.fn(),
  failExpiredWorkflowRun: vi.fn(),
  failExpiredWorkflowResume: vi.fn(),
  resumeWorkflowRun: vi.fn(),
}));

vi.mock("@/lib/workflow/run", () => workflowMocks);

it("registers the drainable handlers with retry metadata and no mailbox worker", async () => {
  const work = vi.fn();
  await registerHandlers({ work } as unknown as PgBoss);
  expect(work.mock.calls.map(([queue]) => queue)).toEqual([
    QUEUES.kbProcess, QUEUES.workflowRun, QUEUES.workflowResume, QUEUES.workflowFailed,
  ]);
  for (const [, options] of work.mock.calls) {
    expect(options).toEqual({ batchSize: 1, includeMetadata: true });
  }
  await work.mock.calls[2][2]([{ data: { approvalId: "approval-id" } }]);
  expect(workflowMocks.resumeWorkflowRun).toHaveBeenCalledWith("approval-id", false);
});

// Exercises the kb.process handler together with a real pg-boss queue, which
// is the coverage gap that let a retryable failure get stuck at `processing`
// forever with no error recorded: process-entry.test.ts tests processKbEntry
// in isolation, and queues.test.ts tests the queue in isolation, but nothing
// drove the two together with the retry limit actually exhausted.
describe("kb.process handler against a real queue", () => {
  let adminId: string;

  beforeEach(async () => {
    const [row] = await db
      .insert(user)
      .values({
        id: `handlers-test-${crypto.randomUUID()}`,
        name: "Handlers Admin",
        email: `handlers-test-${crypto.randomUUID()}@example.com`,
        role: "admin",
      })
      .returning({ id: user.id });
    adminId = row.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.delete(kbEntries);
  });

  afterAll(async () => {
    await stopBoss();
  });

  it("writes status = failed with the error text once pg-boss exhausts every retry", async () => {
    vi.spyOn(embeddings, "embedTexts").mockRejectedValue(
      new RetryableAiError("Azure is rate-limiting embedding requests.")
    );

    const [entry] = await db
      .insert(kbEntries)
      .values({
        title: "Flaky",
        sourceType: "article",
        content: "Refunds are issued within fourteen days.",
        uploadedByUserId: adminId,
      })
      .returning({ id: kbEntries.id });
    const entryId = entry.id;

    const boss = await getBoss();
    const jobId = await boss.send(QUEUES.kbProcess, { entryId }, { ...RETRY_OPTIONS, priority: 100 });

    // Drive every attempt through pg-boss's real retry state machine — fetch()
    // increments retryCount exactly as the running worker would, and fail()
    // decides retry vs. terminal from the real retryLimit — but invoke the
    // handler directly rather than through boss.work(), so the test does not
    // have to wait out real-time backoff delays between attempts.
    for (let attempt = 0; attempt <= RETRY_OPTIONS.retryLimit; attempt++) {
      const [job] = await boss.fetch<{ entryId: string }>(QUEUES.kbProcess, {
        batchSize: 1,
        includeMetadata: true,
        ignoreStartAfter: true,
      });

      expect(job?.id).toBe(jobId);
      expect(job!.retryCount).toBe(attempt);
      expect(job!.retryLimit).toBe(RETRY_OPTIONS.retryLimit);

      await expect(handleKbProcessJob(job!)).rejects.toThrow(RetryableAiError);
      await boss.fail(QUEUES.kbProcess, job!.id);

      const [row] = await db.select().from(kbEntries).where(eq(kbEntries.id, entryId));
      if (attempt < RETRY_OPTIONS.retryLimit) {
        expect(row.status).toBe("processing");
        expect(row.errorMessage).toBeNull();
      } else {
        expect(row.status).toBe("failed");
        expect(row.errorMessage).toMatch(/rate-limiting/);
      }
    }

    // pg-boss agrees the job is terminally done — nothing left to fetch, no
    // further retry is scheduled.
    expect((await boss.getJobById(QUEUES.kbProcess, jobId!))?.state).toBe("failed");
    await boss.deleteJob(QUEUES.kbProcess, jobId!);
  });
});

it.each([false, true])("passes retry exhaustion (%s) to the workflow runner", async (lastAttempt) => {
  const job = {
    id: "job-id", data: { ticketId: "ticket-id", runId: "run-id", trigger: "manual" },
    retryCount: lastAttempt ? RETRY_OPTIONS.retryLimit : 0,
    retryLimit: RETRY_OPTIONS.retryLimit,
  } as unknown as JobWithMetadata<JobPayloads["workflow.run"]>;
  workflowMocks.startWorkflowRun.mockRejectedValueOnce(new Error("Workflow failed."));
  await expect(handleWorkflowRunJob(job)).rejects.toThrow("Workflow failed.");
  expect(workflowMocks.startWorkflowRun).toHaveBeenLastCalledWith("ticket-id", "run-id", "job-id", lastAttempt);
});

it("uses the original job identity when handling workflow failures", async () => {
  const job = {
    data: { ticketId: "ticket-id", runId: "run-id", trigger: "manual" },
    sourceId: "original-job-id",
  } as JobWithMetadata<JobPayloads["workflow.failed"]>;
  await handleWorkflowFailedJob(job);
  expect(workflowMocks.failExpiredWorkflowRun).toHaveBeenCalledWith("ticket-id", "run-id", "original-job-id");
});
