import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as route from "./route";

const mocks = vi.hoisted(() => ({
  after: vi.fn<(run: () => Promise<void>) => void>(),
  begin: vi.fn(),
  sql: vi.fn(),
  poll: vi.fn(),
  drain: vi.fn(),
}));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/db/client", () => ({ db: { $client: { begin: mocks.begin } } }));
vi.mock("@/lib/ingestion/poll-mailbox", () => ({ pollAllMailboxes: mocks.poll }));
vi.mock("@/lib/jobs/drain", () => ({ drainQueues: mocks.drain }));

function request(headers: HeadersInit = { "x-cron-secret": "test-secret" }) {
  return new Request("http://localhost/api/cron/poll-mailbox", { method: "POST", headers });
}

describe("mailbox cron", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("CRON_SECRET", "test-secret");
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.begin.mockImplementation((run) => run(mocks.sql));
    mocks.sql.mockResolvedValueOnce([{ acquired: true }]).mockResolvedValueOnce([]);
    mocks.poll.mockResolvedValue([{ id: "support", ingested: 2, error: null }]);
    mocks.drain.mockResolvedValue({ processed: 1, completed: 1, failed: 0 });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("only exports a POST handler", () => {
    expect(route).not.toHaveProperty("GET");
  });

  it.each([
    new Headers(),
    new Headers({ authorization: "Bearer test-secret" }),
    new Headers({ "x-cron-secret": "wrong" }),
  ])(
    "rejects invalid POST authorization",
    (headers) => {
      expect(route.POST(request(headers)).status).toBe(401);
      expect(mocks.after).not.toHaveBeenCalled();
    },
  );

  it("rejects requests when the cron secret is unset", () => {
    vi.stubEnv("CRON_SECRET", undefined);
    expect(route.POST(request({ "x-cron-secret": "undefined" })).status).toBe(401);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("returns 202 before acquiring the lock, polling, and draining in after", async () => {
    const response = route.POST(request());
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: true });
    expect(mocks.after).toHaveBeenCalledOnce();
    expect(mocks.begin).not.toHaveBeenCalled();

    await mocks.after.mock.calls[0][0]();
    expect(mocks.sql.mock.calls[0][0].join("")).toContain("pg_try_advisory_lock");
    expect(mocks.sql.mock.calls[1][0].join("")).toContain("pg_advisory_unlock");
    expect(mocks.poll.mock.invocationCallOrder[0]).toBeLessThan(mocks.drain.mock.invocationCallOrder[0]);
    expect(mocks.drain).toHaveBeenCalledWith({ deadlineMs: expect.any(Number), supervise: true });
    expect(console.info).toHaveBeenCalledOnce();
  });

  it("skips polling and draining when the advisory lock is held", async () => {
    mocks.sql.mockReset().mockResolvedValueOnce([{ acquired: false }]);
    expect(route.POST(request()).status).toBe(202);
    await mocks.after.mock.calls[0][0]();
    expect(mocks.sql).toHaveBeenCalledOnce();
    expect(mocks.poll).not.toHaveBeenCalled();
    expect(mocks.drain).not.toHaveBeenCalled();
  });

  it("releases the advisory lock and logs a failed background run", async () => {
    mocks.poll.mockRejectedValue(new Error("Polling failed"));
    expect(route.POST(request()).status).toBe(202);
    await mocks.after.mock.calls[0][0]();
    expect(mocks.sql.mock.calls[1][0].join("")).toContain("pg_advisory_unlock");
    expect(console.error).toHaveBeenCalledWith("Mailbox cron failed", "Polling failed");
  });
});
