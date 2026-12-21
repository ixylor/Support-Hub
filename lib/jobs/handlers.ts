import type { JobWithMetadata, PgBoss } from "pg-boss";
import { markKbEntryFailed, processKbEntry } from "@/lib/kb/process-entry";
import { failExpiredWorkflowResume, failExpiredWorkflowRun, resumeWorkflowRun, startWorkflowRun } from "@/lib/workflow/run";
import { QUEUES, type JobPayloads } from "./queues";

export async function handleKbProcessJob(job: JobWithMetadata<JobPayloads["kb.process"]>): Promise<void> {
  try {
    await processKbEntry(job.data.entryId);
  } catch (error) {
    // pg-boss increments retryCount on re-fetch. Record terminal failure on
    // the entry once the queue has no further attempt to make.
    if (job.retryCount >= job.retryLimit) {
      const message = error instanceof Error ? error.message : "Processing failed.";
      await markKbEntryFailed(job.data.entryId, message);
    }
    throw error;
  }
}

export async function handleWorkflowRunJob(job: JobWithMetadata<JobPayloads["workflow.run"]>): Promise<void> {
  await startWorkflowRun(job.data.ticketId, job.data.runId, job.id, job.retryCount >= job.retryLimit);
}

export async function handleWorkflowResumeJob(job: JobWithMetadata<JobPayloads["workflow.resume"]>): Promise<void> {
  await resumeWorkflowRun(job.data.approvalId, job.retryCount >= job.retryLimit);
}

export async function handleWorkflowFailedJob(job: JobWithMetadata<JobPayloads["workflow.failed"]>): Promise<void> {
  if ("approvalId" in job.data) {
    await failExpiredWorkflowResume(job.data.approvalId);
  } else if (job.data.runId && job.sourceId) {
    await failExpiredWorkflowRun(job.data.ticketId, job.data.runId, job.sourceId);
  }
}

export async function registerHandlers(boss: PgBoss): Promise<void> {
  const options = { batchSize: 1, includeMetadata: true } as const;
  async function work<T>(queue: string, handler: (job: JobWithMetadata<T>) => Promise<void>) {
    await boss.work<T, void, typeof options>(queue, options, ([job]) => handler(job));
  }
  await work(QUEUES.kbProcess, handleKbProcessJob);
  await work(QUEUES.workflowRun, handleWorkflowRunJob);
  await work(QUEUES.workflowResume, handleWorkflowResumeJob);
  await work(QUEUES.workflowFailed, handleWorkflowFailedJob);
}
