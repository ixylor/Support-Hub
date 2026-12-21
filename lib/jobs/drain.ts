import type { JobWithMetadata } from "pg-boss";
import { getBoss } from "./boss";
import { handleKbProcessJob, handleWorkflowFailedJob, handleWorkflowResumeJob, handleWorkflowRunJob } from "./handlers";
import { QUEUES, type JobPayloads } from "./queues";

export async function drainQueues({ deadlineMs, supervise = false }: { deadlineMs: number; supervise?: boolean }) {
  let completed = 0;
  let failed = 0;
  if (Date.now() >= deadlineMs) return { processed: 0, completed, failed };

  const boss = await getBoss();
  // Scheduled invocations may end before pg-boss's supervisor timer fires.
  // Run queue maintenance here so expired jobs can still be retried.
  if (supervise) {
    for (const queue of [QUEUES.kbProcess, QUEUES.workflowRun, QUEUES.workflowResume, QUEUES.workflowFailed]) {
      if (Date.now() >= deadlineMs) break;
      await boss.supervise(queue);
    }
  }

  async function runOne<K extends keyof JobPayloads>(
    queue: K,
    handler: (job: JobWithMetadata<JobPayloads[K]>) => Promise<void>
  ): Promise<boolean> {
    if (Date.now() >= deadlineMs) return false;
    const [job] = await boss.fetch<JobPayloads[K]>(queue, { batchSize: 1, includeMetadata: true });
    if (!job) return false;

    try {
      await handler(job);
    } catch (error) {
      await boss.fail(queue, job.id, { message: error instanceof Error ? error.message : String(error) });
      failed += 1;
      return true;
    }
    await boss.complete(queue, job.id);
    completed += 1;
    return true;
  }

  // Give each queue a turn so a large backlog cannot starve replies.
  while (Date.now() < deadlineMs) {
    const kb = await runOne(QUEUES.kbProcess, handleKbProcessJob);
    const workflow = await runOne(QUEUES.workflowRun, handleWorkflowRunJob);
    const resume = await runOne(QUEUES.workflowResume, handleWorkflowResumeJob);
    const workflowFailed = await runOne(QUEUES.workflowFailed, handleWorkflowFailedJob);
    if (!kb && !workflow && !resume && !workflowFailed) break;
  }

  return { processed: completed + failed, completed, failed };
}
