"use client";

import { Button } from "@/components/ui/button";
import { Copy } from "lucide-react";
import { ticketReference, ticketNumberPath } from "@/lib/tickets/reference";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { RowActions } from "@/components/dashboard/row-actions";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { DeleteTicket } from "./delete-ticket";
import { RunWorkflowButton } from "./run-workflow-button";

export function TicketActions({ number, ticketId, viewerId, admin, canDelete, retry, runReason, assignedToViewer }: {
  number: number; ticketId: string; viewerId: string; admin: boolean; canDelete: boolean; retry: boolean; runReason?: string; assignedToViewer: boolean;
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

  return (
    <>
      <RowActions label="Ticket actions">
        {admin ? <RunWorkflowButton ticketId={ticketId} reason={runReason} retry={retry} /> : null}
        {admin ? <DropdownMenuItem disabled={assigning || assignedToViewer} onClick={assign}>Assign to me</DropdownMenuItem> : null}
        <DropdownMenuItem onClick={() => copyTicketText(window.location.href, "link")}>Copy link</DropdownMenuItem>
        <DropdownMenuItem onClick={() => copyTicketText(ticketReference(number), "number")}>Copy ticket number</DropdownMenuItem>
        {admin ? <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" disabled={!canDelete}
          title={canDelete ? undefined : "Resolve or triage out the ticket first."}
          onClick={() => setConfirm(true)}>Delete ticket</DropdownMenuItem></> : null}
      </RowActions>
      <DeleteTicket ticketId={ticketId} open={confirm} onOpenChange={setConfirm} />
    </>
  );
}

async function copyTicketText(text: string, kind: "link" | "number") {
  try {
    await navigator.clipboard.writeText(text);
    toast.add({ description: kind === "link" ? "Ticket link copied." : "Ticket number copied.", type: "success" });
  } catch {
    toast.add({ description: kind === "link" ? "Could not copy the ticket link." : "Could not copy the ticket number.", type: "error" });
  }
}

export function CopyTicketReference({ number, subject }: { number: number; subject: string }) {
  const reference = ticketReference(number);
  return <Button type="button" variant="outline" size="xs"
    className="h-6 min-h-0 rounded-sm border-border px-1.5 text-xs text-muted-foreground tabular-nums"
    aria-label={"Copy " + reference + " with subject and link"} onClick={() => {
    const link = new URL(ticketNumberPath(number), window.location.origin).href;
    return copyTicketText([reference, subject, link].join(" "), "link");
  }}>{reference}<Copy aria-hidden="true" /></Button>;
}
