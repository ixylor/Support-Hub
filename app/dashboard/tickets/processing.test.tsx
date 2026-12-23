import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TicketActivity, TicketProcessing } from "@/lib/tickets/activity";
import * as refresh from "./live-ticket-refresh";
import { ProcessingPanel, TicketWorkPanel } from "./processing";

const addToast = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ toast: { add: addToast } }));
vi.mock("./live-ticket-refresh", { spy: true });
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/dashboard/tickets",
}));

const work: TicketProcessing = { id: "ticket", workId: "run", status: "running", startedAt: 0, step: "choosing" };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows elapsed time and the long wait notice outside the live status", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(119_000);
  render(<ProcessingPanel work={work} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("Choosing how to handle it");
  expect(screen.getByText("1m 59s elapsed")).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(screen.getByText("Taking longer than usual.", { exact: false })).toBeVisible();
  expect(status).toHaveTextContent("Choosing how to handle it");
  expect(status).not.toHaveTextContent("2m 0s elapsed");
});

it("announces completion once for a watched run", () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  const active: TicketActivity = { version: "a", processing: [work], mailboxChecks: {} };
  const complete: TicketActivity = { version: "b", processing: [], mailboxChecks: {} };
  const outcome = { workId: work.workId, message: "A reply is ready to check." };
  const view = render(
    <refresh.TicketActivityProvider initial={active}>
      <TicketWorkPanel ticketId={work.id} canRetry={false} />
    </refresh.TicketActivityProvider>,
  );
  view.rerender(
    <refresh.TicketActivityProvider initial={complete}>
      <TicketWorkPanel ticketId={work.id} outcome={outcome} canRetry={false} />
      <TicketWorkPanel ticketId="other" outcome={{ workId: "unwatched", message: "Reply sent." }} canRetry={false} />
    </refresh.TicketActivityProvider>,
  );
  expect(addToast).toHaveBeenCalledExactlyOnceWith({ description: outcome.message, type: "success" });
  view.rerender(
    <refresh.TicketActivityProvider initial={complete}>
      <TicketWorkPanel ticketId={work.id} outcome={{ ...outcome }} canRetry={false} />
    </refresh.TicketActivityProvider>,
  );
  expect(addToast).toHaveBeenCalledTimes(1);
});

it("still announces a result that becomes visible after the run has finished", () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  const active: TicketActivity = { version: "a", processing: [work], mailboxChecks: {} };
  const complete: TicketActivity = { version: "b", processing: [], mailboxChecks: {} };
  const panel = (initial: TicketActivity, outcome?: { workId: string; message?: string }) => (
    <refresh.TicketActivityProvider initial={initial}>
      <TicketWorkPanel ticketId={work.id} outcome={outcome} canRetry={false} />
    </refresh.TicketActivityProvider>
  );
  const view = render(panel(active));
  view.rerender(panel(complete, { workId: work.workId }));
  expect(addToast).not.toHaveBeenCalled();
  view.rerender(panel(complete, { workId: work.workId, message: "Reply sent." }));
  expect(addToast).toHaveBeenCalledExactlyOnceWith({ description: "Reply sent.", type: "success" });
});

it("does not repeat its effects when only the activity objects change", () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  const watch = vi.fn();
  const finish = vi.fn();
  const activity = vi.spyOn(refresh, "useTicketActivity").mockImplementation(() => ({
    processing: new Map([[work.id, { ...work }]]), refreshing: true, pending: false,
    refresh: vi.fn(), beginWork: vi.fn(), watch, finish, setReaderVersion: vi.fn(), mailboxChecks: {},
  }) as unknown as ReturnType<typeof refresh.useTicketActivity>);
  const panel = () => <TicketWorkPanel ticketId={work.id} outcome={{ workId: "earlier", message: "Reply sent." }} canRetry={false} />;
  const view = render(panel());
  for (let i = 0; i < 5; i++) view.rerender(panel());
  expect(watch).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledTimes(1);
  activity.mockRestore();
});
