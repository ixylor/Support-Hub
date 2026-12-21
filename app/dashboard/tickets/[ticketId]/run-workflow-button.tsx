"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";

export function RunWorkflowButton({ ticketId, reason, retry }: { ticketId: string; reason?: string; retry: boolean }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [busy, setBusy] = useState(false);

  async function run() {
    if (busy || refreshing || reason) return;
    setBusy(true);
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
      toast.add({ description: "Workflow queued.", type: "success" });
      startRefresh(() => router.refresh());
    } catch (error) {
      toast.add({ description: error instanceof Error ? error.message : "Could not queue the workflow.", type: "error" });
      startRefresh(() => router.refresh());
    } finally {
      setBusy(false);
    }
  }

  return reason ? null : (
    <DropdownMenuItem disabled={busy || refreshing} onClick={run}>
      {retry ? "Retry workflow" : "Run workflow again"}
    </DropdownMenuItem>
  );
}
