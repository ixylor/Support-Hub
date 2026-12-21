import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drainQueues } from "./drain";
import { QUEUES } from "./queues";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  complete: vi.fn(),
  fail: vi.fn(),
  supervise: vi.fn(),
  handleKbProcessJob: vi.fn(),
  handleWorkflowRunJob: vi.fn(),
  handleWorkflowResumeJob: vi.fn(),
  handleWorkflowFailedJob: vi.fn(),
}));
vi.mock("./boss", () => ({ getBoss: async () => mocks }));
vi.mock("./handlers", () => mocks);

describe("drainQueues", () => {
  const job = { id: "kb-job", data: { entryId: "entry" }, retryCount: 2, retryLimit: 3 };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    mocks.fetch.mockResolvedValue([]);
  });

  afterEach(() => vi.useRealTimers());

  it("skips expired runs without fetching jobs", async () => {
    expect(await drainQueues({ deadlineMs: Date.now() })).toEqual({ processed: 0, completed: 0, failed: 0 });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("finishes an already-fetched job and stops fetching at the deadline", async () => {
    const deadlineMs = Date.now() + 1000;
    mocks.fetch.mockResolvedValueOnce([job]);
    mocks.handleKbProcessJob.mockImplementation(async () => vi.setSystemTime(deadlineMs));
    expect(await drainQueues({ deadlineMs })).toEqual({ processed: 1, completed: 1, failed: 0 });
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith(QUEUES.kbProcess, { batchSize: 1, includeMetadata: true });
    expect(mocks.handleKbProcessJob).toHaveBeenCalledWith(job);
    expect(mocks.complete).toHaveBeenCalledWith(QUEUES.kbProcess, job.id);
  });

  it("fails a rejected job for pg-boss retry and drains workflow failures along with other jobs", async () => {
    const run = { id: "run-job", data: { ticketId: "ticket", trigger: "manual" }, retryCount: 0, retryLimit: 3 };
    const resume = { id: "resume-job", data: { approvalId: "approval" }, retryCount: 0, retryLimit: 3 };
    const failed = { id: "failed-job", data: { runId: "failed-run", ticketId: "ticket" } };
    mocks.fetch.mockResolvedValueOnce([job]).mockResolvedValueOnce([run]).mockResolvedValueOnce([resume]).mockResolvedValueOnce([failed]);
    mocks.handleKbProcessJob.mockRejectedValueOnce(new Error("Try again"));
    expect(await drainQueues({ deadlineMs: Date.now() + 10_000, supervise: true }))
      .toEqual({ processed: 4, completed: 3, failed: 1 });
    expect(mocks.fail).toHaveBeenCalledExactlyOnceWith(QUEUES.kbProcess, job.id, { message: "Try again" });
    expect(mocks.handleWorkflowRunJob).toHaveBeenCalledWith(run);
    expect(mocks.handleWorkflowResumeJob).toHaveBeenCalledWith(resume);
    expect(mocks.handleWorkflowFailedJob).toHaveBeenCalledWith(failed);
    expect(new Set(mocks.fetch.mock.calls.map(([queue]) => queue))).toEqual(new Set([
      QUEUES.kbProcess, QUEUES.workflowRun, QUEUES.workflowResume, QUEUES.workflowFailed,
    ]));
    expect(mocks.supervise.mock.calls.flat()).toEqual([QUEUES.kbProcess, QUEUES.workflowRun, QUEUES.workflowResume, QUEUES.workflowFailed]);
  });
});
