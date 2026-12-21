"use client";

import { Send, Sparkles } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { Textarea } from "@/components/ui/textarea";

export function ManualReply({ ticketId, saveAsDraft, mailboxAddress, mailUnavailable, hasMessages, replyBlocked, draftingBlocked }: {
  ticketId: string;
  saveAsDraft: boolean;
  mailboxAddress?: string;
  mailUnavailable?: string;
  hasMessages: boolean;
  replyBlocked?: string;
  draftingBlocked?: string;
}) {
  const router = useRouter();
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

  return (
    <Card size="sm" className="mt-4 border-primary/25" data-pause-ticket-refresh={body || busy ? "" : undefined}>
      <CardHeader>
        <CardTitle>Manual reply</CardTitle>
        {mailboxAddress ? <p className="break-all text-xs text-muted-foreground">From {mailboxAddress}</p> : null}
      </CardHeader>
      <CardContent className="space-y-3">
        <Textarea aria-label="Manual reply" value={body} readOnly={busy !== null} maxLength={20000}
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
}
