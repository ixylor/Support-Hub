"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";

export function DeleteTicket({ ticketId, compact = false }: { ticketId: string; compact?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/tickets/${ticketId}`, { method: "DELETE" });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Could not delete ticket.");
      }
      if (compact) router.refresh();
      else router.replace("/dashboard/tickets");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not delete ticket.");
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <AlertDialog onOpenChange={(open, event) => { if (!open && busy) event.cancel(); }}>
        <AlertDialogTrigger
          render={
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              title="Delete ticket permanently"
            />
          }
        >
          <Trash2 />
          <span>{busy ? "Deleting…" : compact ? "Delete" : "Delete permanently"}</span>
        </AlertDialogTrigger>
        <AlertDialogContent data-pause-ticket-refresh="">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete ticket permanently?</AlertDialogTitle>
            <AlertDialogDescription>This removes the conversation, workflow history, and approval records. It cannot be undone or reopened.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="normal-case tracking-normal" disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction className="normal-case tracking-normal" variant="destructive" onClick={remove} disabled={busy} aria-busy={busy}>
              {busy ? <Spinner /> : null}
              {busy ? "Deleting…" : "Delete permanently"}
            </AlertDialogAction>
          </AlertDialogFooter>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
