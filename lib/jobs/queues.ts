import type { workflowRunTriggerEnum } from "@/lib/db/schema";

// Queue names and their payload shapes live together so an enqueue with the
// wrong body is a compile error rather than a job that fails at 3am.
export const QUEUES = {
  kbProcess: "kb.process",
  workflowRun: "workflow.run",
  workflowResume: "workflow.resume",
  workflowFailed: "workflow.failed",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface JobPayloads {
  "kb.process": { entryId: string };
  "workflow.run": { ticketId: string; trigger: (typeof workflowRunTriggerEnum.enumValues)[number]; runId: string };
  "workflow.resume": { approvalId: string };
  "workflow.failed": JobPayloads["workflow.run"] | JobPayloads["workflow.resume"];
}

export const RETRY_OPTIONS = {
  retryLimit: 3,
  retryBackoff: true,
} as const;
