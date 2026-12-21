"use client";

import { useSyncExternalStore } from "react";
import { formatTicketRelativeTime, formatTicketTime } from "@/lib/tickets/time";

const TICK_MS = 15_000;
const subscribers = new Set<() => void>();
let interval: number | undefined;

function subscribeRelative(callback: () => void) {
  subscribers.add(callback);
  interval ??= window.setInterval(() => {
    subscribers.forEach((subscriber) => subscriber());
  }, TICK_MS);
  return () => {
    subscribers.delete(callback);
    if (subscribers.size === 0) {
      window.clearInterval(interval);
      interval = undefined;
    }
  };
}

const subscribeStatic = () => () => {};
const relativeSnapshot = () => Math.floor(Date.now() / TICK_MS) * TICK_MS;
const staticSnapshot = () => 1;
const serverSnapshot = () => 0;

export function LocalTime({ at, relative = false }: { at: Date; relative?: boolean }) {
  const now = useSyncExternalStore(
    relative ? subscribeRelative : subscribeStatic,
    relative ? relativeSnapshot : staticSnapshot,
    serverSnapshot,
  );
  const iso = at.toISOString();
  const full = now ? formatTicketTime(at) : undefined;
  return (
    <time dateTime={iso} title={full} aria-label={full}>
      {full && relative ? formatTicketRelativeTime(at, now) : full ?? "…"}
    </time>
  );
}
