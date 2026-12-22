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

function activityTime(at: Date) {
  return at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function calendarTime(at: Date, now: number) {
  return at.toDateString() === new Date(now).toDateString() ? "Today, " + activityTime(at) : formatTicketTime(at);
}

export function LocalTime({ at, format = "full" }: { at: Date; format?: "full" | "activity" | "calendar" | "checked" }) {
  const live = format === "checked" || format === "calendar";
  const now = useSyncExternalStore(
    live ? subscribeRelative : subscribeStatic,
    live ? relativeSnapshot : staticSnapshot,
    serverSnapshot,
  );
  const full = now ? formatTicketTime(at) : undefined;
  let label = full;
  if (full && format === "checked") label = checkedTime(at, now);
  if (full && format === "activity") label = activityTime(at);
  if (full && format === "calendar") label = calendarTime(at, now);
  return (
    <time className="tabular-nums" dateTime={at.toISOString()} title={full} aria-label={full}>
      {label ?? "…"}
    </time>
  );
}

function checkedTime(at: Date, now: number) {
  const seconds = Math.max(0, Math.floor((now - at.getTime()) / 1000));
  return seconds < 60 ? seconds + "s ago" : formatTicketRelativeTime(at, now);
}
