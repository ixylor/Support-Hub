"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { ApprovalDecision } from "@/lib/workflow/approvals";
import { MailboxBadge } from "@/components/mailbox-badge";
import type { MailboxBadgeMailbox } from "@/lib/mailbox/types";

export interface ApprovalProposal {
  body?: string;
  reason?: string;
}

const OVERRIDE_LABELS: Record<string, string> = {
  triage_out: "Continue processing",
  escalate: "Answer it anyway",
  close: "Keep ticket open",
};

export function ApprovalPanel({
  ticketId, approvalId, kind, confidence, proposal, citations, saveAsDraft, mailbox, mailUnavailable, blockedReason,
}: {
  ticketId: string;
  approvalId: string;
  kind: string;
  confidence: number;
  proposal: ApprovalProposal;
  citations: { chunkId: string; entryId: string; title: string }[];
  saveAsDraft: boolean;
  mailbox: MailboxBadgeMailbox;
  mailUnavailable?: string;
  blockedReason?: string;
}) {
  const router = useRouter();
  const helpId = useId();
  const [mode, setMode] = useState<"idle" | "edit" | "reject">("idle");
  const [text, setText] = useState(proposal.body ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<ApprovalDecision | null>(null);
  const [resolved, setResolved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isSend = kind === "send_email";
  const approveLabel = isSend ? saveAsDraft ? "Approve & save" : "Approve & send" : kind === "close" ? "Resolve ticket" : "Approve";
  const reason = blockedReason ?? (mode === "reject" ? (!note.trim() ? "Add a note explaining what was wrong." : undefined)
    : (isSend ? mailUnavailable : undefined) ?? (mode === "edit" && !text.trim() ? "Type a reply first." : undefined));

  async function decide(decision: ApprovalDecision, fields: Record<string, string> = {}) {
    if (busy || resolved || blockedReason || (reason && (decision === "approve" || decision === "edit" || decision === "reject_feedback"))) return;
    setBusy(decision);
    setError(null);
    try {
      const response = await fetch(`/api/tickets/${ticketId}/approvals/${approvalId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, ...fields }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string; code?: string } | null;
      if (response.status === 409) {
        if (payload?.code === "approval_not_pending") setResolved(true);
        toast.add({ description: payload?.error ?? "This review is no longer pending.", type: "error" });
        router.refresh();
      } else if (!response.ok) {
        throw new Error(payload?.error ?? "Could not record the decision.");
      } else {
        setResolved(true);
        router.refresh();
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not record the decision.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card data-testid="approval-panel" size="sm" className="overflow-visible rounded-md border border-warning/50 border-l-4 border-l-warning bg-warning-subtle shadow-none gap-3 py-4 data-[size=sm]:[--card-spacing:--spacing(3.5)] [&_.text-muted-foreground]:text-foreground/80"
      data-pause-ticket-refresh={busy || (!resolved && mode !== "idle") ? "" : undefined}>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div><p className="text-[13px] text-muted-foreground">Next step</p><CardTitle>{resolved ? "Review recorded" : "Needs your review"}</CardTitle></div>
        {!resolved ? <Badge variant="secondary" className="tabular-nums">{Math.round(confidence * 100)}% confidence</Badge> : null}
      </CardHeader>
      <CardContent className="space-y-3">
        {isSend ? <p className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground">{saveAsDraft ? "Will be saved as a draft in" : "Will be sent from"} <MailboxBadge mailbox={mailbox} /></p> : null}
        {proposal.reason && proposal.body ? <p className="break-words text-sm font-medium">{proposal.reason}</p> : null}
        {!resolved && mode === "edit" ? (
          <Textarea aria-label="Reply" autoFocus className="max-w-[70ch]" value={text} rows={8} readOnly={!!busy}
            onChange={(event) => setText(event.target.value)} />
        ) : proposal.body ? (
          <div className="max-w-[70ch] whitespace-pre-wrap break-words text-sm leading-[1.6]">
            {kind === "close" ? <p className="mb-2 text-xs text-muted-foreground">Previous reply</p> : null}
            {proposal.body}
          </div>
        ) : <p className="text-sm leading-relaxed">{proposal.reason}</p>}

        {citations.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            Sources{" "}
            {citations.map((citation, index) => (
              <span key={citation.chunkId}>{index > 0 ? ", " : ""}
                <a className="underline" href={`/dashboard/knowledge-base#${citation.entryId}`}>{citation.title}</a>
              </span>
            ))}
          </p>
        ) : null}

        {!resolved && mode === "reject" ? (
          <Textarea aria-label="What was wrong" autoFocus className="max-w-[70ch]" value={note} rows={4} readOnly={!!busy}
            placeholder="What should be different?" onChange={(event) => setNote(event.target.value)} />
        ) : null}

        {!resolved ? (
          <div className="z-20 flex flex-wrap items-center gap-2 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:border-t max-md:bg-background max-md:px-4 [&>button]:px-2.5 max-md:justify-end max-md:pt-2 max-md:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            {mode === "reject" ? (
              <Button disabled={!!busy || !!reason} aria-describedby={reason ? helpId : undefined}
                aria-busy={busy === "reject_feedback"} onClick={() => decide("reject_feedback", { feedback: note })}>
                {busy === "reject_feedback" ? <Spinner /> : null} Send back
              </Button>
            ) : (
              <Button disabled={!!busy || !!reason} aria-describedby={reason ? helpId : undefined}
                className="max-md:order-last" title={reason} aria-busy={busy === "approve" || busy === "edit"}
                onClick={() => mode === "edit" ? decide("edit", { editedBody: text }) : decide("approve")}>
                {busy === "approve" || busy === "edit" ? <Spinner /> : null} {approveLabel}
              </Button>
            )}
            {mode === "idle" ? (
              <>
                {isSend && proposal.body ? <Button variant="outline" disabled={!!busy || !!blockedReason} onClick={() => setMode("edit")} aria-label="Edit reply">Edit</Button> : null}
                <Button variant="outline" className="max-md:mr-auto max-md:-order-1" disabled={!!busy || !!blockedReason} onClick={() => setMode("reject")} aria-label="Reject with feedback">Reject</Button>


              </>
            ) : <Button variant="ghost" disabled={!!busy || !!blockedReason} onClick={() => setMode("idle")}>Cancel</Button>}
          </div>
        ) : null}
        {!resolved && mode === "idle" ? (
          <details className="text-[13px]">
            <summary className="flex min-h-11 cursor-pointer items-center text-muted-foreground underline underline-offset-2">Other review actions</summary>
            <div className="flex flex-wrap gap-2">
              {OVERRIDE_LABELS[kind] ? <Button variant="outline" disabled={!!busy || !!blockedReason} onClick={() => decide("override", { overrideAction: "continue" })}>{OVERRIDE_LABELS[kind]}</Button> : null}
              <Button variant="outline" disabled={!!busy || !!blockedReason} onClick={() => decide("take_over")}>Take over</Button>
            </div>
          </details>
        ) : null}
        {!resolved && reason ? <p id={helpId} className="text-xs text-muted-foreground">{reason}</p> : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </CardContent>
    </Card>
  );
}
