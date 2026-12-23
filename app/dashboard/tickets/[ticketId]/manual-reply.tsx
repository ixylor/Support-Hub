"use client";

import { ReplyRecipientFields, ReplyRecipientWarning, useReplyRecipients } from "./reply-recipients";
import { Send, Sparkles } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { ReplyEditor } from "@/components/reply-editor";
import { MailboxBadge } from "@/components/mailbox-badge";
import { useTicketActivity } from "../live-ticket-refresh";
import { cn } from "@/lib/utils";
import type { MailboxBadgeMailbox } from "@/lib/mailbox/types";
import type { ReplyRecipients } from "@/lib/mail/recipients";
import {
  MAX_REPLY_TEXT, replyDocumentFromText, replyDocumentHasText, replyDocumentToText, validateReplyDocument,
} from "@/lib/mail/reply-document";

export function ManualReply({ ticketId, saveAsDraft, mailbox, mailUnavailable, hasMessages, requester, requesterName, recipientRevision, replyBlocked, draftingBlocked, hideWhenEmpty }: {
  ticketId: string;
  saveAsDraft: boolean;
  mailbox: MailboxBadgeMailbox;
  mailUnavailable?: string;
  hasMessages: boolean;
  requester: string;
  requesterName?: string;
  recipientRevision?: string;
  replyBlocked?: string;
  draftingBlocked?: string;
  hideWhenEmpty?: boolean;
}) {
  const router = useRouter();
  const { processing } = useTicketActivity();
  const sendHelp = useId();
  const draftHelp = useId();
  const requestId = useRef<string | null>(null);
  const [document, setDocument] = useState(() => replyDocumentFromText(""));
  const [editorVersion, setEditorVersion] = useState(0);
  const [busy, setBusy] = useState<"draft" | "send" | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [uncertainRecipients, setUncertainRecipients] = useState<ReplyRecipients | null>(null);
  const body = replyDocumentToText(document);
  const hasText = replyDocumentHasText(document);
  const hasUnsentWork = JSON.stringify(document) !== JSON.stringify(replyDocumentFromText(""));
  const working = processing.has(ticketId);
  const defaults = useReplyRecipients(ticketId, requester, !(working || hideWhenEmpty) || hasUnsentWork, recipientRevision);
  const selection = uncertainRecipients ? {
    ...defaults, recipients: uncertainRecipients, reason: undefined, loading: false, unavailable: false,
  } : defaults;
  const workReason = working ? "This email is still being processed." : undefined;
  const emptyReplyReason = "Type a reply first.";
  const sendReason = workReason ?? replyBlocked ?? mailUnavailable ?? selection.reason ?? (!hasText ? emptyReplyReason
    : body.length > MAX_REPLY_TEXT ? "Reply is too long."
    : !validateReplyDocument(document) ? "The reply exceeds the formatting limit." : undefined);
  const draftReason = workReason ?? draftingBlocked ?? (!hasMessages ? "Wait for a customer email first." : hasText ? "Clear your reply to request a draft." : undefined);
  const hidden = (working || hideWhenEmpty) && !hasUnsentWork && !busy;

  async function submit(action: "draft" | "send") {
    if (busy || (action === "send" ? sendReason : draftReason)) return;
    setBusy(action);
    setNotice(null);
    let receivedResponse = false;
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (action === "send") headers["Idempotency-Key"] = requestId.current ??= crypto.randomUUID();
      const response = await fetch(`/api/tickets/${ticketId}/reply`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action, body, ...(action === "send" && { document, recipients: selection.recipients }) }),
      });
      receivedResponse = true;
      const payload = (await response.json().catch(() => null)) as {
        body?: string; error?: string; code?: string; delivery?: "sent" | "drafted";
      } | null;
      if (response.status === 409) {
        toast.add({ description: payload?.error ?? "Could not complete the reply.", type: "error" });
        router.refresh();
        return;
      }
      if (!response.ok) {
        if (payload?.code === "delivery_uncertain") setUncertainRecipients(selection.recipients);
        throw new Error(payload?.error ?? "Could not complete the reply.");
      }
      setDocument(replyDocumentFromText(action === "draft" ? payload?.body ?? "" : ""));
      setEditorVersion((version) => version + 1);
      if (action === "send") {
        requestId.current = null;
        setUncertainRecipients(null);
        selection.retry();
        setNotice({ text: payload?.delivery === "drafted" ? "Draft saved in Outlook." : "Reply sent." });
      }
      router.refresh();
    } catch (error) {
      if (action === "send" && !receivedResponse) setUncertainRecipients(selection.recipients);
      setNotice({ text: error instanceof Error ? error.message : "Could not complete the reply.", error: true });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Reply to customer" hidden={hidden} className={cn("reply-dock min-h-0 min-w-0 flex-col gap-2 border-t bg-background px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] max-md:max-h-[60dvh] md:px-6", hidden ? "hidden" : "flex")}
      data-pause-ticket-refresh={hasUnsentWork || selection.edited || busy ? "" : undefined}>
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        <div className="grid min-w-0 gap-2">
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">From <MailboxBadge mailbox={mailbox} /></p>
          <ReplyRecipientFields selection={selection} requester={requester} requesterName={requesterName}
            mailboxAddress={mailbox.address} disabled={!!busy || !!uncertainRecipients} />
          <ReplyEditor key={editorVersion} ticketId={ticketId} label="Manual reply" document={document} readOnly={busy !== null || !!uncertainRecipients}
            emptyHelpId={sendReason === emptyReplyReason ? sendHelp : undefined} onChange={setDocument} placeholder="Write a reply" />
        </div>
      </div>
      <ReplyRecipientWarning recipients={selection.recipients} requester={requester} requesterName={requesterName} />
      <div className="flex shrink-0 flex-wrap items-center gap-2 max-md:[&>button]:flex-1">
        <Button size="sm" variant="outline" disabled={!!busy || !!draftReason} aria-describedby={draftReason ? draftHelp : undefined}
          aria-busy={busy === "draft"} onClick={() => submit("draft")}>
          {busy === "draft" ? <Spinner /> : <Sparkles data-icon="inline-start" />} Draft with agent
        </Button>
        <Button size="sm" disabled={!!busy || !!sendReason} aria-describedby={sendReason ? sendHelp : undefined}
          aria-busy={busy === "send"} onClick={() => submit("send")}>
          {busy === "send" ? <Spinner /> : <Send data-icon="inline-start" />} {uncertainRecipients ? "Check delivery" : saveAsDraft ? "Save draft in Outlook" : "Send"}
        </Button>
      </div>
      {(sendReason || draftReason || notice) && <div className="grid shrink-0 gap-1 text-xs text-muted-foreground">
        {sendReason && <p id={sendHelp}>{sendReason}</p>}
        {draftReason && <p id={draftHelp} className={draftReason === sendReason ? "sr-only" : undefined}>{draftReason}</p>}
        {notice && <p role={notice.error ? "alert" : "status"} className={notice.error ? "text-destructive" : undefined}>{notice.text}</p>}
      </div>}
    </section>
  );
}
