"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/dashboard/page-header";
import { ResponsiveDialog } from "@/components/dashboard/responsive-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { changePassword, useSession } from "@/lib/auth/client";

export default function AccountPage() {
  const { data: session } = useSession();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (newPassword.length < 8) {
      setMessage("Use at least 8 characters for your new password.");
      return;
    }
    if (currentPassword === newPassword) {
      setMessage("Your new password must be different from the current password.");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const result = await changePassword({ currentPassword, newPassword, revokeOtherSessions: true });
      if (result.error) {
        setMessage(result.error.message ?? "Could not change your password.");
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setMessage("Password changed. Other sessions were signed out.");
    } catch {
      setMessage("Could not change your password. Please try again.");
    } finally {
      setBusy(false);
    }
  }


  return (
    <div className="mx-auto w-full max-w-2xl">
      <PageHeader title="My account" description="Manage your sign-in credentials." action={
        <ResponsiveDialog title="Change password" description="Use at least 8 characters. Other sessions will be signed out."
          trigger={<Button>Change password</Button>}>
          <form className="grid gap-3" onSubmit={submit}>
            <Label htmlFor="current-password">Current password</Label>
            <Input id="current-password" type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
            <Label htmlFor="new-password">New password</Label>
            <Input id="new-password" type="password" autoComplete="new-password" minLength={8} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
            <Button disabled={busy} type="submit">{busy ? "Updating…" : "Save password"}</Button>
            {message ? <p role="status" className="text-sm text-muted-foreground">{message}</p> : null}
          </form>
        </ResponsiveDialog>
      } />
      <dl className="divide-y rounded-md border px-4 text-sm">
        <div className="grid gap-1 py-3 sm:grid-cols-[8rem_1fr]"><dt className="text-muted-foreground">Name</dt><dd className="break-all">{session?.user.name ?? "…"}</dd></div>
        <div className="grid gap-1 py-3 sm:grid-cols-[8rem_1fr]"><dt className="text-muted-foreground">Email</dt><dd data-testid="account-email" className="break-all">{session?.user.email ?? "…"}</dd></div>
      </dl>
    </div>
  );
}
