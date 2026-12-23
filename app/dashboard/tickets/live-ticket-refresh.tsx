"use client";

import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef,
  useState, useSyncExternalStore, useTransition, type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import type { ProcessingStep, TicketActivity, TicketProcessing } from "@/lib/tickets/activity";
import { TICKETS_PATH } from "@/lib/tickets/inbox";

const FAST = 3_000;
const SLOW = 15_000;
const MAX_RETRY = 60_000;
const REQUEST_TIMEOUT = 12_000;
const PAUSE_SELECTOR = [
  "[data-pause-ticket-refresh]",
  "[data-ticket-panes] select:focus",
  '[data-slot="sheet-content"][data-ticket-review][data-open]',
  ...["popover", "dialog", "alert-dialog", "select", "dropdown-menu", "combobox"].map(
    (slot) => `[data-slot="${slot}-content"][data-open]`,
  ),
].join(", ");

const emptyProcessing = new Map<string, TicketProcessing>();
const noOp = () => {};
const listeners = new Set<() => void>();
let processingCount = 0;

function publishProcessingCount(count: number) {
  if (processingCount === count) return;
  processingCount = count;
  listeners.forEach((listener) => listener());
}

function subscribeToCount(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useProcessingCount() {
  return useSyncExternalStore(subscribeToCount, () => processingCount, () => 0);
}

type ActivityControls = {
  processing: ReadonlyMap<string, TicketProcessing>;
  mailboxChecks: TicketActivity["mailboxChecks"];
  refreshing: boolean;
  pending: boolean;
  refresh: () => void;
  beginWork: (id: string, step: ProcessingStep | null, workId?: string) => (workId: string | null) => void;
  watch: (workId: string) => void;
  finish: (id: string, workId: string, message?: string) => void;
  setReaderVersion: (reader: { id: string; version: string }) => void;
};

const ActivityContext = createContext<ActivityControls>({
  processing: emptyProcessing, mailboxChecks: {}, refreshing: false, pending: false, refresh: noOp,
  beginWork: () => noOp, watch: noOp, finish: noOp, setReaderVersion: noOp,
});

export function useTicketActivity() {
  return useContext(ActivityContext);
}

export function RenderedTicketVersion({ id, version }: { id: string; version: string }) {
  const { setReaderVersion } = useTicketActivity();
  useLayoutEffect(() => { setReaderVersion({ id, version }); }, [id, version, setReaderVersion]);
  return null;
}

export function TicketActivityProvider({ initial, children }: { initial: TicketActivity; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [reader, setReaderVersion] = useState<{ id: string; version: string }>();
  const [observation, setObservation] = useState<{ activity: TicketActivity; sequence: number }>();
  const [optimistic, setOptimistic] = useState<ReadonlyMap<string, TicketProcessing>>(emptyProcessing);
  const [editing, setEditing] = useState(false);
  const [visible, setVisible] = useState(true);
  const [refreshing, startRefresh] = useTransition();
  const refreshInFlight = useRef(false);
  const wake = useRef(noOp);
  const fastUntil = useRef(0);
  const attempted = useRef(0);
  const watching = useRef(new Set<string>());
  const announced = useRef(new Set<string>());

  const processing = useMemo(() => {
    const tickets = new Map((observation?.activity ?? initial).processing.map((item) => [item.id, item]));
    for (const [id, item] of optimistic) {
      if (!tickets.has(id)) tickets.set(id, item);
    }
    return tickets;
  }, [initial, observation, optimistic]);

  useEffect(() => { publishProcessingCount(processing.size); }, [processing.size]);
  useEffect(() => () => publishProcessingCount(0), []);

  const replace = useRef(router.replace);
  useEffect(() => { replace.current = router.replace; }, [router]);
  useEffect(() => {
    let stopped = false;
    let expired = false;
    let queued = false;
    let failures = 0;
    let sequence = 0;
    let timer: ReturnType<typeof setTimeout>;
    let request: AbortController | undefined;
    let pausedRequest: AbortController | undefined;
    const pageVisible = () => document.visibilityState !== "hidden";

    function schedule(delay: number) {
      clearTimeout(timer);
      if (!stopped && !expired && pageVisible()) timer = setTimeout(poll, delay);
    }

    async function poll() {
      if (stopped || expired || !pageVisible()) return;
      if (request) {
        queued = true;
        return;
      }
      clearTimeout(timer);
      const controller = new AbortController();
      request = controller;
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
      let delay = SLOW;
      try {
        const response = await fetch("/api/tickets/activity", { cache: "no-store", signal: controller.signal });
        if (stopped || controller.signal.aborted) return;
        if (response.status === 401 || response.redirected) {
          expired = true;
          replace.current("/login");
          return;
        }
        if (!response.ok) throw new Error("Could not check ticket activity.");
        const activity: TicketActivity = await response.json();
        if (stopped || controller.signal.aborted) return;
        failures = 0;
        delay = activity.processing.length || Date.now() < fastUntil.current ? FAST : SLOW;
        setObservation({ activity, sequence: ++sequence });
        setOptimistic((previous) => {
          const confirmed = activity.processing.filter((item) => previous.get(item.id)?.workId === item.workId);
          if (!confirmed.length) return previous;
          const next = new Map(previous);
          confirmed.forEach(({ id }) => next.delete(id));
          return next;
        });
      } catch {
        if (pausedRequest !== controller) delay = Math.min(MAX_RETRY, FAST * 2 ** Math.min(++failures, 5));
      } finally {
        clearTimeout(timeout);
        request = undefined;
        const immediately = queued && (failures === 0 || pausedRequest === controller);
        pausedRequest = undefined;
        queued = false;
        schedule(immediately ? 0 : delay);
      }
    }

    function visibilityChanged() {
      setVisible(pageVisible());
      if (pageVisible()) void poll();
      else {
        clearTimeout(timer);
        queued = false;
        pausedRequest = request;
        request?.abort();
      }
    }

    wake.current = () => { void poll(); };
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("focus", poll);
    window.addEventListener("online", poll);
    visibilityChanged();
    return () => {
      stopped = true;
      clearTimeout(timer);
      request?.abort();
      wake.current = noOp;
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("focus", poll);
      window.removeEventListener("online", poll);
    };
  }, []);

  useEffect(() => {
    function checkEditing() {
      setEditing(!!document.querySelector(PAUSE_SELECTOR));
    }
    const observer = new MutationObserver(checkEditing);
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["data-open", "data-pause-ticket-refresh"],
    });
    function checkFocus() {
      queueMicrotask(checkEditing);
    }
    document.addEventListener("focusin", checkFocus);
    document.addEventListener("focusout", checkFocus);
    checkEditing();
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", checkFocus);
      document.removeEventListener("focusout", checkFocus);
    };
  }, []);

  const observedVersion = observation?.activity.version;
  const mailboxChecks = (observation?.activity ?? initial).mailboxChecks;
  const currentReader = reader && pathname === TICKETS_PATH + "/" + reader.id ? reader : undefined;
  const pending = observedVersion !== undefined &&
    (observedVersion !== initial.version || !!currentReader && observedVersion !== currentReader.version);

  const refresh = useCallback(() => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    attempted.current = observation?.sequence ?? 0;
    startRefresh(() => router.refresh());
  }, [observation, router]);

  useEffect(() => {
    if (refreshing) return;
    if (refreshInFlight.current) refreshInFlight.current = false;
    if (!pending || !visible || editing || !observation || attempted.current === observation.sequence) return;
    if (!document.querySelector(PAUSE_SELECTOR)) refresh();
  }, [editing, observation, pending, refresh, refreshing, visible]);

  const watch = useCallback((workId: string) => {
    if (!announced.current.has(workId)) watching.current.add(workId);
  }, []);

  const finish = useCallback((id: string, workId: string, message?: string) => {
    setOptimistic((previous) => {
      if (previous.get(id)?.workId !== workId) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
    // A page can render the finished run just before its reply is visible. Keep
    // watching until a later render knows the result.
    if (!message || !watching.current.delete(workId)) return;
    announced.current.add(workId);
    toast.add({ description: message, type: "success" });
  }, []);

  const beginWork = useCallback((id: string, step: ProcessingStep | null, workId = "") => {
    const item: TicketProcessing = { id, step, workId, status: "running", startedAt: Date.now() };
    fastUntil.current = Date.now() + 30_000;
    setOptimistic((previous) => new Map(previous).set(id, item));
    wake.current();

    return (confirmedId: string | null) => {
      setOptimistic((previous) => {
        if (previous.get(id) !== item) return previous;
        const next = new Map(previous);
        if (confirmedId) next.set(id, { ...item, workId: confirmedId });
        else next.delete(id);
        return next;
      });
      if (confirmedId) watch(confirmedId);
      fastUntil.current = Date.now() + 30_000;
      wake.current();
    };
  }, [watch]);

  return (
    <ActivityContext.Provider value={{ processing, mailboxChecks, refreshing, pending: pending && editing, refresh, beginWork, watch, finish, setReaderVersion }}>
      {children}
    </ActivityContext.Provider>
  );
}

export function TicketRefreshButton({ className }: { className?: string }) {
  const { refresh, refreshing } = useTicketActivity();
  return (
    <Button className={className} variant="ghost" size="sm" onClick={refresh}
      disabled={refreshing} aria-busy={refreshing}>
      <RefreshCw data-icon="inline-start" className={cn(refreshing && "motion-safe:animate-spin")} />
      {refreshing ? "Refreshing…" : "Refresh tickets"}
    </Button>
  );
}

export function NewTicketActivity({ className }: { className?: string }) {
  const { refresh, refreshing, pending } = useTicketActivity();
  if (!pending) return null;
  return (
    <Button className={className} variant="outline" size="sm" onClick={refresh} disabled={refreshing} aria-busy={refreshing}>
      {refreshing ? "Refreshing…" : "New activity"}
    </Button>
  );
}
