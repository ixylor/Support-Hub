"use client";

import { ResponsiveDialog } from "@/components/dashboard/responsive-dialog";
import { useIsMobile } from "@/hooks/use-mobile";
import { Send, Sparkles } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { Textarea } from "@/components/ui/textarea";
import { MailboxBadge } from "@/components/mailbox-badge";
import type { MailboxBadgeMailbox } from "@/lib/mailbox/types";

export function ManualReply({ ticketId, saveAsDraft, mailbox, mailUnavailable, hasMessages, showMobileAction, mobileResolve, replyBlocked, draftingBlocked }: {
  ticketId: string;
  saveAsDraft: boolean;
  mailbox: MailboxBadgeMailbox;
  mailUnavailable?: string;
  hasMessages: boolean;
  showMobileAction: boolean;
  mobileResolve: ReactNode;
  replyBlocked?: string;
  draftingBlocked?: string;
}) {
  const router = useRouter();
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const sendHelp = useId();
  const draftHelp = useId();
  const requestId = useRef<string | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState<"draft" | "send" | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const sendReason = replyBlocked ?? mailUnavailable ?? (!body.trim() ? "Type a reply first." : undefined);
  const draftReason = draftingBlocked ?? (!hasMessages ? "Wait for a customer email first." : body.trim() ? "Clear your reply to request a draft." : undefined);

  async function submit(action: "draft" | "send") {
    if (busy || (action === "send" ? sendReason : draftReason)) return;
    setBusy(action);
    setNotice(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (action === "send") headers["Idempotency-Key"] = requestId.current ??= crypto.randomUUID();
      const response = await fetch(`/api/tickets/${ticketId}/reply`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action, body }),
      });
      const payload = (await response.json().catch(() => null)) as {
        body?: string; error?: string; delivery?: "sent" | "drafted";
      } | null;
      if (response.status === 409) {
        toast.add({ description: payload?.error ?? "Could not complete the reply.", type: "error" });
        router.refresh();
        return;
      }
      if (!response.ok) throw new Error(payload?.error ?? "Could not complete the reply.");
      if (action === "draft") setBody(payload?.body ?? "");
      else {
        setBody("");
        requestId.current = null;
        setNotice({ text: payload?.delivery === "drafted" ? "Draft saved in Outlook." : "Reply sent." });
      }
      router.refresh();
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Could not complete the reply.", error: true });
    } finally {
      setBusy(null);
    }
  }

  const form = (
    <Card size="sm" className="rounded-md shadow-none in-[.dashboard-form]:border-0 in-[.dashboard-form]:p-0 in-[.dashboard-form]:ring-0" data-pause-ticket-refresh={body || busy ? "" : undefined}>
      <CardHeader>
        <CardTitle className="in-[.dashboard-form]:sr-only">Reply to customer</CardTitle>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">From <MailboxBadge mailbox={mailbox} /></p>
      </CardHeader>
      <CardContent className="space-y-3">
        <Textarea autoFocus aria-label="Manual reply" value={body} readOnly={busy !== null} maxLength={20000}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Write a reply…" rows={5} />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={!!busy || !!sendReason} aria-describedby={sendReason ? sendHelp : undefined}
            aria-busy={busy === "send"} onClick={() => submit("send")}>
            {busy === "send" ? <Spinner /> : <Send />}
            {saveAsDraft ? "Save draft in Outlook" : "Send"}
          </Button>
          <Button size="sm" variant="secondary" disabled={!!busy || !!draftReason} aria-describedby={draftReason ? draftHelp : undefined}
            aria-busy={busy === "draft"} onClick={() => submit("draft")}>
            {busy === "draft" ? <Spinner /> : <Sparkles />} Draft with agent
          </Button>
        </div>
        {sendReason ? <p id={sendHelp} className="text-xs text-muted-foreground">{sendReason}</p> : null}
        {draftReason ? <p id={draftHelp} className="text-xs text-muted-foreground">{draftReason}</p> : null}
        {notice ? <p role={notice.error ? "alert" : "status"} className={notice.error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{notice.text}</p> : null}
      </CardContent>
    </Card>
  );
  const trigger = <Button className="min-h-11">Reply</Button>;
  if (mobile) {
    return (
      <div data-pause-ticket-refresh={open || busy ? "" : undefined}
        className={showMobileAction ? "fixed inset-x-0 bottom-0 z-20 flex items-center justify-between gap-2 border-t bg-background px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]" : "min-w-0"}>
        <ResponsiveDialog title="Reply to customer" trigger={trigger} open={open} onOpenChange={setOpen}>{form}</ResponsiveDialog>
        {showMobileAction ? mobileResolve : null}
      </div>
    );
  }
  return open ? form : <Button id="write-reply" variant="outline" className="min-h-11 w-full justify-start text-muted-foreground"
    onClick={() => setOpen(true)}>Write a reply</Button>;
}
