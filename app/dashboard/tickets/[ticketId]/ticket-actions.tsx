"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RowActions } from "@/components/dashboard/row-actions";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { DeleteTicket } from "./delete-ticket";
import { RunWorkflowButton } from "./run-workflow-button";

export function TicketActions({ ticketId, viewerId, admin, canDelete, retry, runReason, assignedToViewer }: {
  ticketId: string; viewerId: string; admin: boolean; canDelete: boolean; retry: boolean; runReason?: string; assignedToViewer: boolean;
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [assigning, setAssigning] = useState(false);

  async function assign() {
    setAssigning(true);
    try {
      const response = await fetch("/api/tickets/" + ticketId + "/assign", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ assigneeUserId: viewerId }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error ?? "Could not assign this ticket.");
      }
      router.refresh();
    } catch (error) {
      toast.add({ type: "error", description: error instanceof Error ? error.message : "Could not assign this ticket." });
    } finally {
      setAssigning(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.add({ description: "Ticket link copied.", type: "success" });
    } catch {
      toast.add({ description: "Could not copy the ticket link.", type: "error" });
    }
  }

  return (
    <>
      <RowActions label="Ticket actions">
        {admin ? <RunWorkflowButton ticketId={ticketId} reason={runReason} retry={retry} /> : null}
        {admin ? <DropdownMenuItem disabled={assigning || assignedToViewer} onClick={assign}>Assign to me</DropdownMenuItem> : null}
        <DropdownMenuItem onClick={copy}>Copy link</DropdownMenuItem>
        {admin ? <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" disabled={!canDelete}
          title={canDelete ? undefined : "Resolve or triage out the ticket first."}
          onClick={() => setConfirm(true)}>Delete ticket</DropdownMenuItem></> : null}
      </RowActions>
      <DeleteTicket ticketId={ticketId} open={confirm} onOpenChange={setConfirm} />
    </>
  );
}
