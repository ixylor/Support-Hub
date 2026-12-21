import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { listMailboxConnections } from "@/lib/mailbox/connection";
import { getConfiguredMailboxProviders, getMailboxCredentialHints } from "@/lib/mailbox/oauth-credentials";
import { microsoftSignInError } from "@/lib/mailbox/microsoft-delegated";
import { IntegrationsForm } from "./integrations-form";

export default async function IntegrationsSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  // The nav hides this link from non-admins, but that alone doesn't stop
  // direct navigation — the layout only checks for a session, not a role.
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session || (session.user as { role: string }).role !== "admin") {
    redirect("/dashboard");
  }

  const [connections, configuredProviders, credentialHints] = await Promise.all([
    listMailboxConnections(),
    getConfiguredMailboxProviders(),
    getMailboxCredentialHints(),
  ]);
  const mailboxRows = connections.map(({ id, provider, mailboxAddress, status, lastPolledAt, lastError, authMode, delegatedVia, sendMode }) =>
    ({ id, provider, mailboxAddress, status, lastPolledAt, lastError, authMode, delegatedVia, sendMode })
  );

  const rawError = (await searchParams).error;
  const errorCode = Array.isArray(rawError) ? rawError[0] : rawError;
  const callbackError = errorCode
    ? errorCode === "mailbox_already_connected"
      ? "That Google Workspace mailbox already has an active connection."
      : microsoftSignInError(errorCode, "Could not connect the mailbox. Please try again.")
    : null;

  return (
    <div className="max-w-2xl">
      <h1 className="mb-4 text-xl font-semibold">Mailbox Integration</h1>
      {callbackError ? <p role="alert" className="mb-4 break-words text-sm text-destructive">{callbackError}</p> : null}
      <IntegrationsForm connections={mailboxRows} configuredProviders={configuredProviders} credentialHints={credentialHints} />
    </div>
  );
}
