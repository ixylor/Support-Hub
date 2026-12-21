"use client";

import { Bot, CheckCircle2, ChevronDown, CircleDot, Clock3, RotateCcw, XCircle } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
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
          <Badge variant={entry.status === "rejected" ? "destructive" : "secondary"} className="h-auto whitespace-normal break-words text-left normal-case tracking-normal">
            {entry.outcome ?? "Completed"}
          </Badge>
        </span>
        <span className="block text-xs text-muted-foreground"><LocalTime at={entry.at} /></span>
      </span>
    </>
  );
}

export function RunTimeline({ entries }: { entries: TimelineEntry[] }) {
  const [filter, setFilter] = useState("all");
  const filtered = entries.filter(({ kind }) => filter === "all" || kind === (filter === "agents" ? "agent" : "approval"));

  return (
    <Card size="sm">
      <CardHeader>
        <ToggleGroup value={[filter]} onValueChange={([next]) => { if (next) setFilter(next); }}
          aria-label="Filter workflow activity" size="sm" variant="outline" spacing={0}>
          <ToggleGroupItem className="normal-case tracking-normal data-pressed:bg-muted data-pressed:text-foreground" value="all">All</ToggleGroupItem>
          <ToggleGroupItem className="normal-case tracking-normal data-pressed:bg-muted data-pressed:text-foreground" value="agents">Agents</ToggleGroupItem>
          <ToggleGroupItem className="normal-case tracking-normal data-pressed:bg-muted data-pressed:text-foreground" value="reviews">Reviews</ToggleGroupItem>
        </ToggleGroup>
      </CardHeader>
      <CardContent>
        {filtered.length === 0 ? (
          <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <CircleDot className="size-4" />{entries.length ? "No matching events." : "No workflow activity yet."}
          </p>
        ) : (
          <ol className="divide-y">
            {filtered.map((entry) => (
              <li key={entry.id}>
                {entry.detail ? (
                  <Collapsible>
                    <CollapsibleTrigger className="group flex w-full items-start gap-3 py-3 text-left">
                      <EntrySummary entry={entry} />
                      <ChevronDown className="mt-1 size-4 shrink-0 text-muted-foreground group-data-[panel-open]:rotate-180" />
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <p className="mb-3 ml-10 max-w-[72ch] whitespace-pre-wrap break-words text-sm text-muted-foreground">{entry.detail}</p>
                    </CollapsibleContent>
                  </Collapsible>
                ) : <div className="flex items-start gap-3 py-3"><EntrySummary entry={entry} /></div>}
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
