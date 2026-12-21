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

function compactTime(at: Date, now: number) {
  const seconds = Math.max(0, (now - at.getTime()) / 1000);
  if (seconds < 60) return "Now";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h";
  return Math.floor(seconds / 86400) + "d";
}

export function LocalTime({ at, relative = false, compact = false }: { at: Date; relative?: boolean; compact?: boolean }) {
  const now = useSyncExternalStore(
    relative ? subscribeRelative : subscribeStatic,
    relative ? relativeSnapshot : staticSnapshot,
    serverSnapshot,
  );
  const iso = at.toISOString();
  const full = now ? formatTicketTime(at) : undefined;
  return (
    <time className="tabular-nums" dateTime={iso} title={full} aria-label={full}>
      {full && relative ? (compact ? compactTime(at, now) : formatTicketRelativeTime(at, now)) : full ?? "…"}
    </time>
  );
}
