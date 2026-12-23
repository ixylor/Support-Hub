"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/dashboard/page-header";
import { ResponsiveDialog } from "@/components/dashboard/responsive-dialog";
import { ResponsiveList } from "@/components/dashboard/responsive-list";
import { RowActions } from "@/components/dashboard/row-actions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import type { MailboxConnection, MailboxProvider } from "@/lib/mailbox/connection";
import type { ConfiguredMailboxProviders, MailboxCredentialHints } from "@/lib/mailbox/oauth-credentials";

type MailboxRow = Pick<MailboxConnection,
  "id" | "provider" | "mailboxAddress" | "status" | "lastPolledAt" | "lastError" | "authMode" | "delegatedVia" | "sendMode"
>;

const microsoftSignIn = "/api/integrations/mailbox/connect?provider=microsoft";

const PROVIDER_LABELS: Record<MailboxProvider, string> = {
  microsoft: "Microsoft 365",
  google: "Google Workspace",
};

const checkTimeFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

async function submit<T>(url: string, body: object, method = "POST"): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(data?.error ?? "The request failed. Please try again.");
  }
  return response.json();
}

export function IntegrationsForm({
  connections,
  callbackError,
  configuredProviders,
  credentialHints,
  origin,
  webFormMailboxId,
}: {
  connections: MailboxRow[];
  callbackError?: string | null;
  configuredProviders: ConfiguredMailboxProviders;
  credentialHints: MailboxCredentialHints;
  origin: string;
  webFormMailboxId: string | null;
}) {
  const router = useRouter();
  const [panel, setPanel] = useState<"connect" | "credentials" | null>(null);
  const [selected, setSelected] = useState<{ id: string; action: "settings" | "disconnect" } | null>(null);
  const [provider, setProvider] = useState<MailboxProvider>("microsoft");
  const [configured, setConfigured] = useState(configuredProviders);
  const [hints, setHints] = useState(credentialHints);
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [webFormError, setWebFormError] = useState("");
  const [savingWebForm, setSavingWebForm] = useState(false);
  const [webFormSaved, setWebFormSaved] = useState(false);
  const redirectUri = `${origin}/api/integrations/mailbox/callback`;
  const hasMicrosoftSignIn = connections.some((connection) =>
    connection.provider === "microsoft" && connection.authMode === "delegated" &&
    connection.status === "active" && !connection.delegatedVia
  );

  async function perform(action: string, run: () => Promise<void>) {
    if (pending) return;
    setPending(action);
    setError(null);
    setSaved(false);
    try {
      await run();
    } catch (error) {
      setError(error instanceof Error ? error.message : "The request failed. Please try again.");
    } finally {
      setPending(null);
    }
  }

  function refreshMailboxList() {
    if (new URLSearchParams(window.location.search).has("error")) {
      router.replace("/dashboard/settings/integrations");
    } else {
      router.refresh();
    }
  }

  function saveCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void perform("save", async () => {
      const result = await submit<{ configured: ConfiguredMailboxProviders; credentialHints: MailboxCredentialHints }>(
        "/api/settings/integrations/credentials", { provider, clientId, clientSecret, tenantId: tenantId.trim() },
      );
      setConfigured(result.configured);
      setHints(result.credentialHints);
      setClientSecret("");
      setSaved(true);
    });
  }

  function addMailbox(event: FormEvent<HTMLFormElement>, authMode: MailboxRow["authMode"]) {
    event.preventDefault();
    const mailboxAddress = new FormData(event.currentTarget).get("mailboxAddress");
    void perform(authMode, async () => {
      await submit("/api/integrations/mailbox", { provider: "microsoft", mailboxAddress, authMode });
      setPanel(null);
      refreshMailboxList();
    });
  }

  function disconnect(connectionId: string) {
    void perform(`disconnect:${connectionId}`, async () => {
      await submit("/api/integrations/mailbox/disconnect", { connectionId });
      setSelected(null);
      refreshMailboxList();
    });
  }

  function changeSendMode(connectionId: string, sendMode: MailboxRow["sendMode"]) {
    void perform(`mode:${connectionId}`, async () => {
      await submit(`/api/integrations/mailbox/${connectionId}`, { sendMode }, "PATCH");
      refreshMailboxList();
    });
  }

  async function saveWebFormMailbox(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const mailboxId = new FormData(event.currentTarget).get("webFormMailbox") || null;
    setSavingWebForm(true);
    setWebFormSaved(false);
    setWebFormError("");
    try {
      await submit("/api/settings/integrations/web-form", { mailboxId }, "PATCH");
      setWebFormSaved(true);
      refreshMailboxList();
    } catch (error) {
      setWebFormError(error instanceof Error ? error.message : "Could not save the mailbox.");
    } finally {
      setSavingWebForm(false);
    }
  }

  const connection = connections.find(({ id }) => id === selected?.id);
  const activeMailboxes = connections.filter(({ status }) => status === "active");
  const preferredWebMailbox = activeMailboxes.find(({ id }) => id === webFormMailboxId);
  const errorMessage = error ? <p role="alert" className="break-words text-sm text-destructive">{error}</p> : null;

  return (
    <div className="space-y-4">
      <PageHeader title="Integrations" description="Connect and manage the mailboxes that receive support requests." action={
        <div className="flex items-center gap-2">
          <Button onClick={() => { setError(null); setPanel("connect"); }}>Connect mailbox</Button>
          <RowActions label="Integration settings">
            <DropdownMenuItem onClick={() => { setError(null); setPanel("credentials"); }}>Configure credentials</DropdownMenuItem>
          </RowActions>
        </div>
      } />
      {callbackError ? <p role="alert" className="break-words text-sm text-destructive">{callbackError}</p> : null}
      <form className="space-y-2 rounded-md border p-4" onSubmit={saveWebFormMailbox}>
        <Label htmlFor="web-form-mailbox">Web form requests use mailbox</Label>
        <div className="flex flex-wrap items-center gap-2">
          <select id="web-form-mailbox" name="webFormMailbox" key={preferredWebMailbox?.id ?? "automatic"}
            className="min-h-11 min-w-0 max-w-full rounded-md border bg-background px-2 text-sm"
            defaultValue={preferredWebMailbox?.id ?? ""} disabled={savingWebForm}
            onChange={() => { setWebFormSaved(false); setWebFormError(""); }}>
            <option value="">Automatic</option>
            {activeMailboxes.map((mailbox) => <option key={mailbox.id} value={mailbox.id}>{mailbox.mailboxAddress}</option>)}
          </select>
          <Button type="submit" variant="outline" disabled={savingWebForm || (!activeMailboxes.length && !webFormMailboxId)}>Save</Button>
        </div>
        {webFormSaved && <p role="status" className="text-sm">Web form mailbox saved.</p>}
        {webFormError && <p role="alert" className="text-sm text-destructive">{webFormError}</p>}
      </form>
      {connections.length ? <ResponsiveList actions columns={[{ name: "Mailbox", width: "29%" }, { name: "Provider", width: "19%" },
        { name: "Status", width: "14%" }, { name: "Replies", width: "15%" }, { name: "Last checked" }]}
        rows={connections.map((mailbox) => {
          const providerLabel = PROVIDER_LABELS[mailbox.provider];
          const status = mailbox.status === "active" ? "Active" : mailbox.status === "error" ? "Error" : "Disconnected";
          const address = <span title={mailbox.mailboxAddress}>{mailbox.mailboxAddress}</span>;
          const checked = mailbox.lastPolledAt ? checkTimeFormat.format(mailbox.lastPolledAt) + " UTC" : "Never";
          return {
            id: mailbox.id, title: address, meta: providerLabel + " · " + status,
            cells: [address, providerLabel, <Badge key="status" variant="secondary">{status}</Badge>,
              mailbox.sendMode === "draft" ? "Save draft" : "Send", <span key="checked" title={checked}>{checked}</span>],
            actions: <RowActions label={"Actions for " + mailbox.mailboxAddress}>
              <DropdownMenuItem onClick={() => { setError(null); setSelected({ id: mailbox.id, action: "settings" }); }}>Mailbox settings</DropdownMenuItem>
              {mailbox.provider === "microsoft" && mailbox.authMode === "delegated" && mailbox.status === "error" ?
                <DropdownMenuItem render={<a href={microsoftSignIn + "&account=" + encodeURIComponent(mailbox.delegatedVia ?? mailbox.mailboxAddress)} />}>Sign in again</DropdownMenuItem> : null}
              {mailbox.status !== "disconnected" ? <DropdownMenuItem variant="destructive" onClick={() => {
                setError(null);
                setSelected({ id: mailbox.id, action: "disconnect" });
              }}>Disconnect</DropdownMenuItem> : null}
            </RowActions>,
          };
        })}
      /> : <p className="rounded-md border p-5 text-sm text-muted-foreground">No mailboxes connected. Connect a mailbox to start receiving support tickets.</p>}
      <ResponsiveDialog title="Mailbox settings" description={connection?.mailboxAddress}
        open={selected?.action === "settings"} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        {connection ? <div className="space-y-3 text-sm">
          <p className="break-words text-muted-foreground">{connection.authMode === "application" ? "App access" : "Signed in as " + (connection.delegatedVia ?? connection.mailboxAddress)}</p>
          {connection.provider === "microsoft" ? <label className="grid gap-1">
            Replies
            <select className="min-h-11 rounded-md border bg-background px-2" value={connection.sendMode} disabled={pending !== null}
              onChange={(event) => changeSendMode(connection.id, event.target.value as MailboxRow["sendMode"])}>
              <option value="send">Send</option><option value="draft">Save draft in Outlook</option>
            </select>
          </label> : <p>Replies are sent directly.</p>}
          {connection.lastError ? <p className="break-words text-destructive">{connection.lastError}</p> : null}
        </div> : null}
        {errorMessage}
      </ResponsiveDialog>
      <ResponsiveDialog title="Disconnect mailbox?" description={connection?.mailboxAddress} open={selected?.action === "disconnect"}
        onOpenChange={(open) => { if (!open && !pending) setSelected(null); }}>
        <p className="text-sm text-muted-foreground">New messages from this mailbox will no longer appear in the ticket queue.</p>
        <Button variant="destructive" disabled={!!pending || !connection} onClick={() => connection && disconnect(connection.id)}>Disconnect mailbox</Button>
        {errorMessage}
      </ResponsiveDialog>
      <ResponsiveDialog title="Connect mailbox" open={panel === "connect"} onOpenChange={(open) => { if (!open) setPanel(null); }}>
        <label className="grid gap-1 text-sm">Provider
          <select className="min-h-11 rounded-md border bg-background px-2" value={provider} onChange={(event) => setProvider(event.target.value as MailboxProvider)}>
            <option value="microsoft">Microsoft 365</option><option value="google">Google Workspace</option>
          </select>
        </label>
              {provider === "microsoft" ? (
        <>
          <section className="space-y-3 border-t pt-4">
            <h2 className="font-medium">Sign in with Microsoft</h2>
            <p className="text-sm text-muted-foreground">
              Reads your mailbox and shared mailboxes you can open in Outlook. If your sign-in expires, sign in again here.
            </p>
            {configured.microsoft ? (
              // This route redirects to Microsoft, so it needs a full page load and must never be prefetched.
              // eslint-disable-next-line @next/next/no-html-link-for-pages
              <a className={buttonVariants()} href={microsoftSignIn}>Sign in with Microsoft</a>
            ) : <p className="text-sm text-muted-foreground">Save Microsoft credentials to enable sign-in.</p>}
            <form className="space-y-2" onSubmit={(event) => addMailbox(event, "delegated")}>
              <Label htmlFor="shared-mailbox-address">Shared mailbox email address</Label>
              <Input id="shared-mailbox-address" name="mailboxAddress" type="email" required maxLength={254} />
              <Button type="submit" variant="outline" disabled={!hasMicrosoftSignIn || pending !== null}>
                {pending === "delegated" ? <Spinner /> : null} Add shared mailbox
              </Button>
              {!hasMicrosoftSignIn ? <p className="text-xs text-muted-foreground">Sign in with Microsoft before adding a shared mailbox.</p> : null}
            </form>
          </section>
          <section className="space-y-3 border-t pt-4">
            <h2 className="font-medium">App access (admin consent)</h2>
            <p className="text-sm text-muted-foreground">
              Requires admin consent for Microsoft Graph Application permissions <code>Mail.ReadWrite</code> and <code>Mail.Send</code>,
              plus a Tenant ID. Works in the background with no sign-in.
            </p>
            <form className="space-y-2" onSubmit={(event) => addMailbox(event, "application")}>
              <Label htmlFor="mailbox-address">Mailbox email address</Label>
              <Input id="mailbox-address" name="mailboxAddress" type="email" required maxLength={254} />
              <Button type="submit" variant="outline" disabled={!configured.microsoftApplication || pending !== null}>
                {pending === "application" ? <Spinner /> : null} Add app access mailbox
              </Button>
              {!configured.microsoftApplication ? <p className="text-xs text-muted-foreground">Save Microsoft credentials with a tenant ID first.</p> : null}
            </form>
          </section>
        </>
      ) : configured.google ? (
        <div>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- OAuth needs a full navigation to the provider. */}
          <a className={buttonVariants()} href="/api/integrations/mailbox/connect?provider=google">Connect Google Workspace mailbox</a>
        </div>
      ) : null}

        {!configured[provider] ? <Button variant="outline" onClick={() => { setClientId(""); setClientSecret(""); setPanel("credentials"); }}>Configure credentials</Button> : null}
        {errorMessage}
      </ResponsiveDialog>
      <ResponsiveDialog title="Mailbox credentials" open={panel === "credentials"} onOpenChange={(open) => { if (!open) setPanel(null); }}>
              <div className="flex flex-wrap gap-2">
        {(Object.keys(PROVIDER_LABELS) as MailboxProvider[]).map((option) => (
          <Button
            key={option}
            variant={provider === option ? "default" : "outline"}
            aria-pressed={provider === option}
            disabled={pending !== null}
            onClick={() => {
              if (provider === option) return;
              setProvider(option);
              setClientId("");
              setClientSecret("");
              setSaved(false);
              setError(null);
            }}
          >
            {PROVIDER_LABELS[option]}
          </Button>
        ))}
      </div>

      <div className="rounded-md border bg-muted/30 p-3 text-sm">
        {provider === "microsoft" ? (
          <>
            <p className="font-medium">Microsoft Entra app registration</p>
            <ol className="mt-2 list-inside list-decimal space-y-1 leading-6 text-muted-foreground">
              <li>Register an app in the tenant that hosts your mailboxes and create a client secret.</li>
              <li>Add the redirect URI below to the app registration for Microsoft sign-in.</li>
              <li>Save the client ID and secret below.</li>
            </ol>
            <p className="mt-3 text-muted-foreground">OAuth redirect URI</p>
            <code className="mt-1 block break-all text-foreground">{redirectUri}</code>
          </>
        ) : (
          <>
            <p className="font-medium">Google Workspace OAuth setup</p>
            <ol className="mt-2 list-inside list-decimal space-y-1 leading-6 text-muted-foreground">
              <li>In Google Cloud Console, enable the Gmail API and create an OAuth client for a Web application.</li>
              <li>Add the redirect URI below to the OAuth client and configure the OAuth consent screen.</li>
              <li>Save the OAuth client ID and secret below, then connect your mailbox.</li>
            </ol>
            <p className="mt-3 text-muted-foreground">
              Support Hub requests <code>gmail.readonly</code> to read messages and attachments and <code>gmail.send</code> to reply.
              Google treats <code>gmail.readonly</code> as restricted. Production use with external workspaces requires OAuth
              verification and may require a security assessment.
            </p>
            <p className="mt-3 text-muted-foreground">OAuth redirect URI</p>
            <code className="mt-1 block break-all text-foreground">{redirectUri}</code>
          </>
        )}
      </div>

      <form className="flex flex-col gap-3" onSubmit={saveCredentials}>
        {provider === "microsoft" ? (
          <div className="space-y-1">
            <Label htmlFor="mailbox-tenant-id">Tenant ID (required for app access)</Label>
            <Input id="mailbox-tenant-id" value={tenantId} placeholder={hints.microsoft.tenantId ?? undefined} onChange={(event) => setTenantId(event.target.value)} />
            {hints.microsoft.tenantId ? <p className="text-muted-foreground">Leave blank to keep the current value.</p> : null}
          </div>
        ) : null}
        <div className="space-y-1">
          <Label htmlFor="mailbox-client-id">Client ID</Label>
          <Input id="mailbox-client-id" value={clientId} placeholder={hints[provider].clientId ?? undefined} onChange={(event) => setClientId(event.target.value)} />
          {hints[provider].clientId ? <p className="text-muted-foreground">Leave blank to keep the current value.</p> : null}
        </div>
        <div className="space-y-1">
          <Label htmlFor="mailbox-client-secret">Client secret</Label>
          <Input id="mailbox-client-secret" type="password" value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} />
          {configured[provider] ? <p className="text-muted-foreground">Leave blank to keep the current value.</p> : null}
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={pending !== null}>{pending === "save" ? <Spinner /> : null} Save credentials</Button>
          {saved ? <span role="status" className="text-sm text-muted-foreground">Saved.</span> : null}
        </div>
      </form>


        {errorMessage}
      </ResponsiveDialog>
    </div>
  );
}
