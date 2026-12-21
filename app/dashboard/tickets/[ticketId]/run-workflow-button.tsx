"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { Spinner } from "@/components/ui/spinner";

export function RunWorkflowButton({ ticketId, reason, retry }: { ticketId: string; reason?: string; retry: boolean }) {
  const router = useRouter();
  const helpId = useId();
  const [refreshing, startRefresh] = useTransition();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);

  async function run() {
    if (busy || refreshing || reason) return;
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch(`/api/tickets/${ticketId}/run`, {
        method: "POST",
        ...(retry ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "retry" }) } : {}),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (response.status === 409) {
        toast.add({ description: payload?.error ?? "Could not queue the workflow.", type: "error" });
        startRefresh(() => router.refresh());
        return;
      }
      if (!response.ok) throw new Error(payload?.error ?? "Could not queue the workflow.");
      setStatus({ text: "Workflow queued." });
      startRefresh(() => router.refresh());
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : "Could not queue the workflow.", error: true });
      startRefresh(() => router.refresh());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2" data-pause-ticket-refresh={busy ? "" : undefined}>
      <Button size="sm" variant="outline" disabled={busy || refreshing || !!reason} aria-busy={busy}
        aria-describedby={reason ? helpId : undefined} onClick={run}>
        {busy ? <Spinner /> : null} {retry ? "Retry workflow" : "Run workflow"}
      </Button>
      {reason ? <p id={helpId} className="text-xs text-muted-foreground">{reason}</p> : null}
      {status ? <p role={status.error ? "alert" : "status"} className={status.error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{status.text}</p> : null}
    </div>
  );
}
