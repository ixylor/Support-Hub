"use client";

import { useState } from "react";
import { LoaderCircle, Plus } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

import { PageHeader } from "@/components/dashboard/page-header";
import { ResponsiveDialog } from "@/components/dashboard/responsive-dialog";
import { ResponsiveList } from "@/components/dashboard/responsive-list";
import { RowActions } from "@/components/dashboard/row-actions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

type ManagedUser = { id: string; name: string; email: string; role: string; createdAt: string };
type ApiPayload = { error?: string; user?: Partial<ManagedUser> };

export function UserManagement({ initialUsers }: { initialUsers: ManagedUser[] }) {
  const [users, setUsers] = useState(initialUsers);
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "agent" });
  const [creating, setCreating] = useState(false);
  const [roleTarget, setRoleTarget] = useState<ManagedUser | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [messageTone, setMessageTone] = useState<"default" | "destructive">("default");

  function showMessage(text: string, tone: "default" | "destructive" = "default") {
    setMessage(text);
    setMessageTone(tone);
  }

  async function request(method: "POST" | "PATCH", body: Record<string, unknown>) {
    const response = await fetch("/api/users", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as ApiPayload | null;
    if (!response.ok) throw new Error(payload?.error ?? "Request failed.");
    return payload;
  }

  async function createUser(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const payload = await request("POST", form);
      if (payload?.user?.id && payload.user.name && payload.user.email) {
        const createdUser: ManagedUser = {
          id: payload.user.id,
          name: payload.user.name,
          email: payload.user.email,
          role: payload.user.role ?? form.role,
          createdAt: new Date().toISOString(),
        };
        setUsers((current) => [createdUser, ...current]);
      }
      setForm({ name: "", email: "", password: "", role: "agent" });
      setCreating(false);
      showMessage("User created. They can sign in with the credentials you provided.");
    } catch (error) {
      showMessage(error instanceof Error ? error.message : "Could not create user.", "destructive");
    } finally {
      setBusy(false);
    }
  }

  async function updateUser(userId: string, role: string | null) {
    if (!role) return;
    setBusy(true);
    setMessage(null);
    try {
      await request("PATCH", { userId, role });
      setUsers((current) => current.map((item) => (item.id === userId ? { ...item, role } : item)));
      setRoleTarget(null);
      showMessage("Role updated.");
    } catch (error) {
      showMessage(error instanceof Error ? error.message : "Could not update role.", "destructive");
    } finally {
      setBusy(false);
    }
  }

  async function resetPassword(userId: string) {
    if (password.length < 8) {
      showMessage("Use at least 8 characters for a password.", "destructive");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await request("PATCH", { userId, password });
      setPassword("");
      setEditing(null);
      showMessage("Password reset. The user can sign in with the new password.");
    } catch (error) {
      showMessage(error instanceof Error ? error.message : "Could not reset password.", "destructive");
    } finally {
      setBusy(false);
    }
  }

  const feedback = message ? (
    <Alert variant={messageTone} aria-live="polite"><AlertDescription>{message}</AlertDescription></Alert>
  ) : null;
  const resetTarget = users.find((item) => item.id === editing);

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4">
      <PageHeader title="Users" description="Manage teammate access and sign-in credentials." action={
        <ResponsiveDialog title="Add teammate" description="Create an account with a temporary password."
          open={creating} onOpenChange={setCreating} trigger={<Button><Plus /> Add teammate</Button>}>
          <form className="flex flex-col gap-3" onSubmit={createUser}>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="user-name">Name</Label>
                <Input id="user-name" required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="user-email">Email</Label>
                <Input id="user-email" type="email" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="user-password">Temporary password</Label>
                <Input id="user-password" type="password" minLength={8} required value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="user-role">Role</Label>
                <Select value={form.role} onValueChange={(value) => value && setForm({ ...form, role: value })}>
                  <SelectTrigger id="user-role" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="agent">Agent</SelectItem>
                    <SelectItem value="admin">Admin</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button disabled={busy} type="submit">
                {busy ? <LoaderCircle className="animate-spin" /> : <Plus />}
                Create user
              </Button>
            </form>
          {feedback}
        </ResponsiveDialog>
      } />
      {!creating && !editing && !roleTarget ? feedback : null}
      <ResponsiveList actions columns={[{ name: "Name", width: "32%" }, { name: "Email" }, { name: "Role", width: "18%" }]}
        rows={users.map((item) => {
          const role = item.role === "admin" ? "Admin" : "Agent";
          const title = <span title={item.name}>{item.name}</span>;
          const email = <span title={item.email}>{item.email}</span>;
          return {
            id: item.id, title, meta: <>{email} · {role}</>, cells: [title, email, role],
            actions: <RowActions label={"Actions for " + item.name}>
              <DropdownMenuItem disabled={busy} onClick={() => { setMessage(null); setRoleTarget(item); }}>Change role</DropdownMenuItem>
              <DropdownMenuItem disabled={busy} onClick={() => { setMessage(null); setPassword(""); setEditing(item.id); }}>Reset password</DropdownMenuItem>
            </RowActions>,
          };
        })}
      />
      <ResponsiveDialog title="Change role" description={roleTarget?.email} open={!!roleTarget}
        onOpenChange={(open) => { if (!open) setRoleTarget(null); }}>
        {roleTarget ? <Select value={roleTarget.role} onValueChange={(value) => updateUser(roleTarget.id, value)} disabled={busy}>
          <SelectTrigger aria-label="Role" className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="agent">Agent</SelectItem><SelectItem value="admin">Admin</SelectItem></SelectContent>
        </Select> : null}
        {feedback}
      </ResponsiveDialog>
      <ResponsiveDialog title="Reset password" description={resetTarget?.email} open={!!resetTarget}
        onOpenChange={(open) => { if (!open) { setEditing(null); setPassword(""); } }}>
        {resetTarget ? <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void resetPassword(resetTarget.id); }}>
          <Label htmlFor="reset-password">New password</Label>
          <Input id="reset-password" type="password" minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} />
          <Button type="submit" disabled={busy}>Save password</Button>
        </form> : null}
        {feedback}
      </ResponsiveDialog>
    </div>
  );
}
