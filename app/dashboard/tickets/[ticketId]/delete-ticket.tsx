"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ticketHref } from "@/lib/tickets/inbox";
import { Spinner } from "@/components/ui/spinner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

export function DeleteTicket({ ticketId, open, onOpenChange }: { ticketId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const query = useSearchParams();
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
      router.replace(ticketHref(new URLSearchParams(query)), { scroll: false });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not delete ticket.");
      setBusy(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(next, event) => { if (!next && busy) event.cancel(); else onOpenChange(next); }}>
        <AlertDialogContent data-pause-ticket-refresh="">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete ticket permanently?</AlertDialogTitle>
            <AlertDialogDescription>This removes the conversation, workflow history, and approval records. It cannot be undone or reopened.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove} disabled={busy} aria-busy={busy}>
              {busy ? <Spinner /> : null}
              {busy ? "Deleting…" : "Delete permanently"}
            </AlertDialogAction>
          </AlertDialogFooter>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        </AlertDialogContent>
      </AlertDialog>
  );
}
