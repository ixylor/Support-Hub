"use client";

import { Bot, CheckCircle2, ChevronDown, CircleDot, Clock3, RotateCcw, XCircle } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import type { TimelineEntry } from "@/lib/workflow/timeline";
import { LocalTime } from "../local-time";

const REVIEW_LABELS: Record<string, string> = {
  send_email: "Reply review", triage_out: "Triage review", escalate: "Escalation review", close: "Resolution review",
};

function EntryIcon({ status, kind }: TimelineEntry) {
  if (status === "pending") return <Clock3 className="size-4 text-warning" />;
  if (status === "rejected") return <XCircle className="size-4 text-destructive" />;
  if (status === "superseded" || status === "overridden" || status === "taken_over") {
    return <RotateCcw className="size-4 text-muted-foreground" />;
  }
  return kind === "agent" ? <Bot className="size-4 text-primary" /> : <CheckCircle2 className="size-4 text-success" />;
}

function EntrySummary({ entry }: { entry: TimelineEntry }) {
  return (
    <>
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted"><EntryIcon {...entry} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{REVIEW_LABELS[entry.label] ?? entry.label}</span>
          <Badge variant={entry.status === "rejected" ? "destructive" : "secondary"} className="h-auto whitespace-normal break-words text-left">
            {entry.outcome ?? "Completed"}
          </Badge>
        </span>
        <span className="block text-xs text-muted-foreground"><LocalTime at={entry.at} /></span>
      </span>
    </>
  );
}

export function RunTimeline({ entries }: { entries: TimelineEntry[] }) {
  const [showAll, setShowAll] = useState(false);
  const newest = [...entries].sort((a, b) => b.at.getTime() - a.at.getTime());
  const visible = showAll ? newest : newest.slice(0, 5);
  if (entries.length === 0) return (
    <p className="flex items-center gap-2 py-2 text-sm text-muted-foreground"><CircleDot className="size-4" />No workflow activity yet.</p>
  );
  return (
    <>
      <ol className="divide-y">
        {visible.map((entry) => (
          <li key={entry.id}>
            {entry.detail ? (
              <Collapsible>
                <CollapsibleTrigger className="group flex min-h-11 w-full items-start gap-2 py-3 text-left">
                  <EntrySummary entry={entry} />
                  <ChevronDown className="mt-1 size-4 shrink-0 text-muted-foreground group-data-[panel-open]:rotate-180" />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <p className="mb-3 ml-8 whitespace-pre-wrap break-words text-sm text-muted-foreground">{entry.detail}</p>
                </CollapsibleContent>
              </Collapsible>
            ) : <div className="flex items-start gap-2 py-3"><EntrySummary entry={entry} /></div>}
          </li>
        ))}
      </ol>
      {entries.length > 5 ? <Button variant="ghost" onClick={() => setShowAll(!showAll)}>{showAll ? "Show recent" : "Show all"}</Button> : null}
    </>
  );
}
