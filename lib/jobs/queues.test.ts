import { afterAll, describe, expect, it } from "vitest";
import { QUEUES, enqueue, getBoss, stopBoss } from "./boss";

describe("job queue", () => {
  afterAll(async () => {
    await stopBoss();
  });

  it("creates every declared queue on start", async () => {
    const boss = await getBoss();

    for (const name of Object.values(QUEUES)) {
      expect(await boss.getQueue(name)).not.toBeNull();
    }
  });

  it("returns the same instance on repeated calls", async () => {
    expect(await getBoss()).toBe(await getBoss());
  });

  it("enqueues a job that the queue then holds", async () => {
    const boss = await getBoss();
    const entryId = crypto.randomUUID();

    const jobId = crypto.randomUUID();
    await enqueue(QUEUES.kbProcess, { entryId }, undefined, { id: jobId, singletonKey: entryId });

    const job = await boss.getJobById(QUEUES.kbProcess, jobId);
    expect(job?.data).toEqual({ entryId });
    await boss.deleteJob(QUEUES.kbProcess, jobId);
  });

  it("enqueues workflow runs with their trigger", async () => {
    const boss = await getBoss();
    const ticketId = crypto.randomUUID();

    const runId = crypto.randomUUID();
    const jobId = crypto.randomUUID();
    await enqueue(QUEUES.workflowRun, { ticketId, trigger: "customer_reply", runId }, undefined, { id: jobId, singletonKey: runId });

    const job = await boss.getJobById(QUEUES.workflowRun, jobId);
    expect(job?.data).toEqual({ ticketId, trigger: "customer_reply", runId });
    expect(job?.singletonKey).toBe(runId);
    await boss.deleteJob(QUEUES.workflowRun, jobId);
  });
});
