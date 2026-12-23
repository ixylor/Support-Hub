import { Suspense, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TicketActivity } from "@/lib/tickets/activity";
import { NewTicketActivity, TicketActivityProvider, TicketRefreshButton, useTicketActivity } from "./live-ticket-refresh";

const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/dashboard/tickets",
}));

const idle: TicketActivity = { version: "a", processing: [], mailboxChecks: {} };
const working: TicketActivity = { ...idle, processing: [{ id: "ticket", workId: "run", status: "running", startedAt: 0, step: "reading" }] };
const fetchActivity = vi.fn();
const response = (activity: TicketActivity) => Response.json(activity);

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

function Controls() {
  const activity = useTicketActivity();
  return (
    <>
      <output>{activity.processing.get("ticket")?.step ?? "idle"}</output>
      <TicketRefreshButton />
      <NewTicketActivity />
      <button onClick={() => activity.beginWork("ticket", "writing")}>Start work</button>
    </>
  );
}

function mount(initial = idle) {
  return render(<TicketActivityProvider initial={initial}><Controls /></TicketActivityProvider>);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  fetchActivity.mockReset().mockImplementation(async () => response(idle));
  vi.stubGlobal("fetch", fetchActivity);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("ticket activity polling", () => {
  it("checks every fifteen seconds when idle and three seconds while working", async () => {
    fetchActivity.mockImplementationOnce(async () => response(idle))
      .mockImplementationOnce(async () => response(working));
    mount();
    await advance(14_999);
    expect(fetchActivity).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(fetchActivity).toHaveBeenCalledTimes(2);
    expect(screen.getByText("reading")).toBeVisible();
    await advance(2_999);
    expect(fetchActivity).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(fetchActivity).toHaveBeenCalledTimes(3);
  });

  it("starts checking immediately and uses the fast rate after a local action", async () => {
    mount();
    await advance(0);
    fireEvent.click(screen.getByText("Start work"));
    await advance(0);
    expect(fetchActivity).toHaveBeenCalledTimes(2);
    await advance(3_000);
    expect(fetchActivity).toHaveBeenCalledTimes(3);
  });

  it("compares the first response to rendered content and defers refresh while editing", async () => {
    fetchActivity.mockImplementation(async () => response({ ...working, version: "b" }));
    const editing = document.createElement("div");
    editing.setAttribute("data-pause-ticket-refresh", "");
    document.body.append(editing);
    try {
      mount();
      await advance(0);
      expect(screen.getByText("reading")).toBeVisible();
      expect(screen.getByRole("button", { name: "New activity" })).toBeVisible();
      expect(router.refresh).not.toHaveBeenCalled();
      await act(async () => { editing.remove(); });
      expect(router.refresh).toHaveBeenCalledTimes(1);
    } finally {
      editing.remove();
    }
  });

  it("lets the user refresh while editing and keeps sidebar sheets out of the pause rule", async () => {
    const overlay = document.createElement("div");
    overlay.setAttribute("data-slot", "sheet-content");
    overlay.setAttribute("data-open", "");
    document.body.append(overlay);
    try {
      fetchActivity.mockImplementationOnce(async () => response({ ...idle, version: "b" }));
      mount();
      await advance(0);
      expect(router.refresh).toHaveBeenCalledTimes(1);
      overlay.setAttribute("data-pause-ticket-refresh", "");
      fetchActivity.mockImplementationOnce(async () => response({ ...idle, version: "c" }));
      await advance(15_000);
      const button = screen.getByRole("button", { name: "New activity" });
      fireEvent.click(button);
      expect(router.refresh).toHaveBeenCalledTimes(2);
    } finally {
      overlay.remove();
    }
  });

  it("coalesces wake events while fetching and aborts on unmount", async () => {
    let resolve!: (value: Response) => void;
    fetchActivity.mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }))
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    const view = mount();
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    expect(fetchActivity).toHaveBeenCalledTimes(1);
    await act(async () => { resolve(response(idle)); });
    await advance(0);
    expect(fetchActivity).toHaveBeenCalledTimes(2);
    const signal: AbortSignal = fetchActivity.mock.calls[1][1].signal;
    view.unmount();
    expect(signal.aborted).toBe(true);
  });

  it("stops when hidden and checks immediately on visibility, focus and reconnect", async () => {
    const visibility = vi.mocked(Object.getOwnPropertyDescriptor(document, "visibilityState")!.get!);
    visibility.mockReturnValue("hidden");
    mount();
    await advance(30_000);
    expect(fetchActivity).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(0);
    expect(fetchActivity).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("focus"));
    await advance(0);
    window.dispatchEvent(new Event("online"));
    await advance(0);
    expect(fetchActivity).toHaveBeenCalledTimes(3);
  });

  it("backs off on consecutive failures and recovers", async () => {
    fetchActivity.mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    mount();
    await advance(5_999);
    expect(fetchActivity).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(fetchActivity).toHaveBeenCalledTimes(2);
    await advance(11_999);
    expect(fetchActivity).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(fetchActivity).toHaveBeenCalledTimes(3);
    await advance(15_000);
    expect(fetchActivity).toHaveBeenCalledTimes(4);
  });

  it("returns to sign-in on an expired session", async () => {
    fetchActivity.mockResolvedValueOnce(new Response(null, { status: 401 }));
    mount();
    await advance(60_000);
    expect(router.replace).toHaveBeenCalledWith("/login");
    expect(fetchActivity).toHaveBeenCalledTimes(1);
  });

  it("refreshes again when a newer version arrives during a refresh", async () => {
    let release!: () => void;
    let settled = false;
    const wait = new Promise<void>((resolve) => { release = () => { settled = true; resolve(); }; });
    function Gate({ version }: { version: string }) {
      if (version === "b" && !settled) throw wait;
      return <span>{version}</span>;
    }
    function Page() {
      const [version, setVersion] = useState("a");
      router.refresh.mockImplementation(() => setVersion(router.refresh.mock.calls.length === 1 ? "b" : "c"));
      return (
        <Suspense fallback={null}>
          <TicketActivityProvider initial={{ ...idle, version }}>
            <Gate version={version} />
            <Controls />
          </TicketActivityProvider>
        </Suspense>
      );
    }
    fetchActivity.mockImplementationOnce(async () => response({ ...working, version: "b" }))
      .mockImplementation(async () => response({ ...idle, version: "c" }));
    render(<Page />);
    await advance(0);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Refreshing/ })).toBeDisabled();
    await advance(3_000);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    await act(async () => { release(); });
    expect(router.refresh).toHaveBeenCalledTimes(2);
    expect(screen.getByText("c")).toBeVisible();
  });
});
