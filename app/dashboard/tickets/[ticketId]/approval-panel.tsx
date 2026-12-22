"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/toast";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { ApprovalDecision } from "@/lib/workflow/approvals";
import { MailboxBadge } from "@/components/mailbox-badge";
import type { MailboxBadgeMailbox } from "@/lib/mailbox/types";
import { ReplyEditor } from "@/components/reply-editor";
import {
  MAX_REPLY_TEXT, replyDocumentFromText, replyDocumentHasText, replyDocumentToText, validateReplyDocument,
} from "@/lib/mail/reply-document";
import { replyApprovalDecision } from "./reply-approval-decision";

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
  ticketId, approvalId, kind, confidence, proposal, citations, saveAsDraft, mailbox, requester, mailUnavailable, blockedReason,
}: {
  ticketId: string;
  approvalId: string;
  kind: string;
  confidence: number;
  proposal: ApprovalProposal;
  citations: { chunkId: string; entryId: string; title: string }[];
  saveAsDraft: boolean;
  mailbox: MailboxBadgeMailbox;
  requester: string;
  mailUnavailable?: string;
  blockedReason?: string;
}) {
  const router = useRouter();
  const helpId = useId();
  const mobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [document, setDocument] = useState(() => replyDocumentFromText(proposal.body ?? ""));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<ApprovalDecision | null>(null);
  const [resolved, setResolved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isSend = kind === "send_email";
  const text = replyDocumentToText(document);
  const decision = isSend ? replyApprovalDecision(proposal.body ?? "", document) : "approve";
  const changed = decision === "edit";
  const approveLabel = isSend
    ? changed ? saveAsDraft ? "Save edited draft" : "Send edited reply"
      : saveAsDraft ? "Approve and save draft" : "Approve and send"
    : kind === "close" ? "Resolve ticket" : "Approve";
  const reason = blockedReason ?? (feedbackOpen ? (!note.trim() ? "Add a note explaining what was wrong." : undefined)
    : (isSend ? mailUnavailable : undefined) ?? (changed && !replyDocumentHasText(document) ? "Type a reply first."
      : isSend && text.length > MAX_REPLY_TEXT ? "Reply is too long."
      : changed && !validateReplyDocument(document) ? "The reply exceeds the formatting limit." : undefined));
  const heading = resolved ? "Review recorded" : isSend ? "Reply ready for you to check"
    : kind === "escalate" ? "This one needs a person" : "Needs your review";
  const confidenceLabel = Math.round(confidence * 100) + "% confidence";
  const paused = busy || (!resolved && (changed || note.length > 0));

  async function decide(decision: ApprovalDecision, fields: Record<string, unknown> = {}) {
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

  const controls = !resolved && (
    <div className="flex shrink-0 flex-col gap-2">
      {feedbackOpen && (
        <Textarea aria-label="What was wrong" autoFocus value={note} rows={2} readOnly={!!busy} className="max-h-[16dvh] resize-y"
          placeholder="What should be different?" onChange={(event) => setNote(event.target.value)} />
      )}
      {reason && <p id={helpId} className="text-xs text-muted-foreground">{reason}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center gap-2 max-md:[&>button]:grow">
        {feedbackOpen ? (
          <>
            <Button disabled={!!busy || !!reason} aria-describedby={reason ? helpId : undefined}
              aria-busy={busy === "reject_feedback"} onClick={() => decide("reject_feedback", { feedback: note })}>
              {busy === "reject_feedback" && <Spinner />} Send back
            </Button>
            <Button variant="ghost" disabled={!!busy} onClick={() => { setFeedbackOpen(false); setNote(""); }}>Cancel</Button>
          </>
        ) : (
          <>
            <Button disabled={!!busy || !!reason} aria-describedby={reason ? helpId : undefined} title={reason}
              className="max-md:w-full" aria-busy={busy === "approve" || busy === "edit"}
              onClick={() => changed ? decide(decision, { editedBody: text, document }) : decide(decision)}>
              {(busy === "approve" || busy === "edit") && <Spinner />} {approveLabel}
            </Button>
            <Button variant="outline" disabled={!!busy || !!blockedReason} onClick={() => setFeedbackOpen(true)}>Ask for changes</Button>
            <Button variant="outline" disabled={!!busy || !!blockedReason} onClick={() => decide("take_over")}>Take over</Button>
            {OVERRIDE_LABELS[kind] && (
              <Button variant="outline" disabled={!!busy || !!blockedReason} onClick={() => decide("override", { overrideAction: "continue" })}>
                {OVERRIDE_LABELS[kind]}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );

  const details = (
    <div className="flex min-w-0 flex-col gap-2.5">
      {isSend && <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        To {requester} {saveAsDraft ? "· Save a draft in" : "from"} <MailboxBadge mailbox={mailbox} />
      </p>}
      {proposal.reason && <p className="break-words text-sm leading-relaxed">{proposal.reason}</p>}
      {isSend ? (
        <>
          <Separator />
          <ReplyEditor label="Reply" document={document} readOnly={!!busy || resolved}
            onChange={setDocument} placeholder={"Reply to " + requester} />
        </>
      ) : proposal.body && (
        <div className="max-h-[16dvh] overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed">
          {kind === "close" && <p className="mb-2 text-xs text-muted-foreground">Previous reply</p>}
          {proposal.body}
        </div>
      )}
      {citations.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Based on{" "}
          {citations.map((citation, index) => (
            <span key={citation.chunkId}>{index > 0 ? ", " : ""}
              <a className="text-primary underline" href={`/dashboard/knowledge-base#${citation.entryId}`}>{citation.title}</a>
            </span>
          ))}
        </p>
      )}
    </div>
  );

  if (mobile && isSend) {
    return (
      <section data-testid="approval-panel" data-pause-ticket-refresh={paused ? "" : undefined}
        className="border-t border-tint-border bg-tint px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="flex items-baseline justify-between gap-2 text-tint-ink">
          <h2 className="font-heading font-extrabold">{heading}</h2>
          {!resolved && <span className="text-xs tabular-nums">{confidenceLabel}</span>}
        </div>
        {!resolved && (
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <p className="mt-1 truncate text-sm text-muted-foreground">{text.split(/\r?\n/).find((line) => line.trim())}</p>
            <SheetTrigger render={<Button className="mt-3 w-full" size="lg">Read the reply</Button>} />
            <SheetContent side="bottom" showCloseButton={false} className="dashboard-form data-[side=bottom]:h-[95dvh] gap-3 overflow-hidden rounded-t-2xl px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]"
              data-pause-ticket-refresh={paused ? "" : undefined}>
              <div className="flex shrink-0 items-center justify-between">
                <SheetTitle className="font-heading text-xl font-extrabold">{resolved ? heading : "Your reply"}</SheetTitle>
                <SheetClose render={<Button variant="ghost">Close</Button>} />
              </div>
              <p className="text-xs text-muted-foreground">{confidenceLabel}</p>
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">{details}</div>
              <Separator />
              {controls}
            </SheetContent>
          </Sheet>
        )}
      </section>
    );
  }

  return (
    <section data-testid="approval-panel" data-pause-ticket-refresh={paused ? "" : undefined}
      className="approval-dock flex min-h-0 min-w-0 flex-col border-t border-tint-border bg-tint max-md:pb-[env(safe-area-inset-bottom)] md:mx-6 md:mb-5 md:overflow-hidden md:rounded-xl md:border md:bg-background md:shadow-[0_7px_24px_-12px_var(--tint-border)]">
      <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-2 bg-tint px-4 py-2.5 text-tint-ink md:px-5">
        <h2 className="font-heading text-lg font-extrabold">{heading}</h2>
        {!resolved && <span className="text-xs tabular-nums">{confidenceLabel}</span>}
      </div>
      <div className="flex min-h-0 min-w-0 flex-col gap-2.5 px-4 pb-4 md:px-5 md:pt-2.5">
        {!resolved && <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto">{details}</div>}
        {controls}
      </div>
    </section>
  );
}
