"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { useTicketActivity } from "../live-ticket-refresh";

export function RunWorkflowButton({ ticketId, reason, retry, inDock }: {
  ticketId: string;
  reason?: string;
  retry: boolean;
  inDock?: boolean;
}) {
  const { beginWork, processing } = useTicketActivity();
  const [busy, setBusy] = useState(false);

  async function run() {
    if (busy || reason || processing.has(ticketId)) return;
    setBusy(true);
    const settle = beginWork(ticketId, null);
    try {
      const response = await fetch(`/api/tickets/${ticketId}/run`, {
        method: "POST",
        ...(retry ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "retry" }) } : {}),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string; workId?: string } | null;
      if (!response.ok || !payload?.workId) throw new Error(payload?.error ?? "Could not start processing.");
      settle(payload.workId);
    } catch (error) {
      settle(null);
      toast.add({ description: error instanceof Error ? error.message : "Could not start processing.", type: "error" });
    } finally {
      setBusy(false);
    }
  }

  if (reason) return null;
  const disabled = busy || processing.has(ticketId);
  return inDock ? (
    <Button size="sm" variant="outline" disabled={disabled} onClick={run}>Try again</Button>
  ) : (
    <DropdownMenuItem disabled={disabled} onClick={run}>
      {retry ? "Retry workflow" : "Run workflow again"}
    </DropdownMenuItem>
  );
}
