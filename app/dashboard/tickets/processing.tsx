"use client";

import { useEffect, useState } from "react";
import { Check, Circle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { PROCESSING_STEPS, type ProcessingStep, type TicketProcessing } from "@/lib/tickets/activity";
import { inFolder } from "@/lib/tickets/inbox";
import type { TicketStatus } from "@/lib/tickets/labels";
import { cn } from "@/lib/utils";
import { useTicketActivity } from "./live-ticket-refresh";
import { RunWorkflowButton } from "./[ticketId]/run-workflow-button";
import { TicketStatusLabel } from "./ticket-labels";

const dockClass = "min-w-0 space-y-2 border-t px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] md:mx-6 md:mb-5 md:rounded-xl md:border md:px-5 md:pb-3 md:shadow-[0_7px_24px_-12px_var(--tint-border)]";

export function ProcessingChip({ reader = false }: { reader?: boolean }) {
  return (
    <Badge variant="outline" data-testid="ticket-status" className={cn(
      "bg-tint text-tint-ink ring-1 ring-inset ring-tint-border",
      reader && "h-9 gap-2 rounded-md px-3 text-[13px] font-semibold",
    )}>
      <Spinner aria-hidden="true" className="motion-reduce:animate-none" />
      Processing
    </Badge>
  );
}

export function TicketReaderStatus({ ticketId, status }: { ticketId: string; status: TicketStatus }) {
  const { processing } = useTicketActivity();
  return inFolder(status, "open") && processing.has(ticketId)
    ? <ProcessingChip reader />
    : <TicketStatusLabel status={status} reader />;
}

export function ProcessingPanel({ work }: { work: TicketProcessing }) {
  const [now, setNow] = useState(work.startedAt);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const firstTick = setTimeout(tick, 0);
    const timer = setInterval(tick, 1_000);
    return () => {
      clearTimeout(firstTick);
      clearInterval(timer);
    };
  }, []);
  const elapsed = Math.max(0, Math.floor((now - work.startedAt) / 1_000));
  const minutes = Math.floor(elapsed / 60);
  const steps: ProcessingStep[] = ["reading", "choosing", "writing"];
  if (work.step === "saving" || work.step === "sending") steps.push(work.step);
  const current = work.step ? steps.indexOf(work.step) : -1;

  return (
    <section role="group" aria-label="Background processing" className={cn(dockClass, "border-tint-border bg-tint text-tint-ink")}>
      <div className="flex items-baseline justify-between gap-2">
        <div role="status" aria-live="polite" aria-atomic="true" className="flex items-center gap-2">
          {!work.step && <Spinner aria-hidden="true" className="shrink-0 motion-reduce:animate-none" />}
          <h2 className="font-heading font-extrabold">Working on this email</h2>
          {work.step && <span className="sr-only">{PROCESSING_STEPS[work.step]}</span>}
        </div>
        <span className="shrink-0 text-xs tabular-nums">{minutes > 0 ? `${minutes}m ` : ""}{elapsed % 60}s elapsed</span>
      </div>
      {current >= 0 && (
        <ol aria-label="Processing steps" className="flex flex-col gap-2 text-xs md:flex-row md:justify-between">
          {steps.map((step, index) => (
            <li key={step} aria-current={index === current ? "step" : undefined}
              className={cn("flex items-center gap-1", index === current && "font-bold", index > current && "text-muted-foreground")}>
              {index < current && <Check className="size-3 shrink-0" aria-hidden="true" />}
              {index === current && <Spinner className="size-3 shrink-0 motion-reduce:animate-none" aria-hidden="true" />}
              {index > current && <Circle className="size-3 shrink-0" aria-hidden="true" />}
              {index < current && <span className="sr-only">Done. </span>}
              {index > current && <span className="sr-only">Upcoming. </span>}
              {PROCESSING_STEPS[step]}
            </li>
          ))}
        </ol>
      )}
      {elapsed >= 120 && <p className="text-sm">Taking longer than usual. It’s safe to leave this page.</p>}
    </section>
  );
}

type Outcome = { workId: string; message?: string };

export function TicketWorkPanel({ ticketId, outcome, failure, canRetry }: {
  ticketId: string;
  outcome?: Outcome;
  failure?: string;
  canRetry: boolean;
}) {
  const { processing, watch, finish } = useTicketActivity();
  const work = processing.get(ticketId);
  // Depend on values, not on the map or its items: those get a new identity on
  // every render during a refresh, and finish() renders again, which would
  // starve the refresh.
  const activeId = work?.workId;
  const finishedId = outcome?.workId;
  const message = outcome?.message;
  useEffect(() => {
    if (activeId) watch(activeId);
    if (finishedId) finish(ticketId, finishedId, message);
  }, [activeId, finish, finishedId, message, ticketId, watch]);

  if (work && work.workId !== outcome?.workId) return <ProcessingPanel work={work} />;
  if (!failure) return null;
  return (
    <section role="alert" className={cn(dockClass, "bg-card text-destructive")}>
      <h2 className="font-heading font-extrabold">Couldn’t finish processing this email</h2>
      <p className="text-sm">{failure}</p>
      {canRetry && <div><RunWorkflowButton ticketId={ticketId} retry inDock /></div>}
    </section>
  );
}
