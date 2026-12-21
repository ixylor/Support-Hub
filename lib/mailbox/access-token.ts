import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mailboxConnections } from "@/lib/db/schema";
import { googleWorkspaceProvider } from "@/lib/ingestion/providers/google-workspace";
import { getMicrosoftAccessToken, type MicrosoftCredentials } from "@/lib/ingestion/providers/microsoft-graph";
import { decryptSecret, encryptSecret } from "@/lib/secrets/crypto";
import { getSecrets } from "@/lib/secrets/store";
import type { MailboxConnection } from "./connection";
import { MailboxAccessError, MailboxCredentialsError, MICROSOFT_SIGN_IN_EXPIRED } from "./errors";
import { MicrosoftSignInError, refreshMicrosoftToken } from "./microsoft-delegated";
import { clientIdSecretKey, clientSecretSecretKey, microsoftTenantIdSecretKey } from "./oauth-credentials";

export async function getMicrosoftCredentials(mode: "application" | "delegated" = "application"): Promise<MicrosoftCredentials> {
  const idKey = clientIdSecretKey("microsoft");
  const secretKey = clientSecretSecretKey("microsoft");
  const secrets = await getSecrets([microsoftTenantIdSecretKey, idKey, secretKey]);
  const tenantId = secrets.get(microsoftTenantIdSecretKey);
  const clientId = secrets.get(idKey);
  const clientSecret = secrets.get(secretKey);
  if (!clientId || !clientSecret || (mode === "application" && !tenantId)) {
    throw new MailboxCredentialsError(mode === "application"
      ? "Microsoft 365 tenant ID, client ID, and client secret are required."
      : "Microsoft 365 client ID and client secret are required.");
  }
  return { tenantId: tenantId || "organizations", clientId, clientSecret };
}

async function getDelegatedMicrosoftAccessToken(connection: MailboxConnection): Promise<string> {
  const credentials = await getMicrosoftCredentials("delegated");
  let encrypted = connection.encryptedRefreshToken;
  while (encrypted) {
    const refreshToken = decryptSecret(encrypted);
    const currentToken = and(
      eq(mailboxConnections.id, connection.id),
      eq(mailboxConnections.status, "active"),
      eq(mailboxConnections.encryptedRefreshToken, encrypted),
    );
    try {
      const tokens = await refreshMicrosoftToken(credentials, refreshToken);
      if (tokens.refreshToken && tokens.refreshToken !== refreshToken) {
        await db.update(mailboxConnections)
          .set({ encryptedRefreshToken: encryptSecret(tokens.refreshToken) }).where(currentToken);
      }
      return tokens.accessToken;
    } catch (error) {
      if (!(error instanceof MicrosoftSignInError) ||
          (error.code !== "invalid_grant" && error.code !== "interaction_required")) throw error;

      const [expired] = await db.update(mailboxConnections)
        .set({ status: "error", lastError: MICROSOFT_SIGN_IN_EXPIRED })
        .where(currentToken).returning({ id: mailboxConnections.id });
      if (expired) throw new MailboxAccessError(MICROSOFT_SIGN_IN_EXPIRED);

      // A concurrent refresh or sign-in may already have replaced this token.
      const [current] = await db.select({
        encrypted: mailboxConnections.encryptedRefreshToken,
      }).from(mailboxConnections).where(and(
        eq(mailboxConnections.id, connection.id), eq(mailboxConnections.status, "active"),
      ));
      encrypted = current?.encrypted ?? null;
    }
  }
  throw new MailboxAccessError(MICROSOFT_SIGN_IN_EXPIRED);
}

export async function getAccessToken(connection: MailboxConnection): Promise<string> {
  if (connection.provider === "microsoft" && connection.authMode === "application") {
    return getMicrosoftAccessToken(await getMicrosoftCredentials());
  }
  if (connection.provider === "microsoft") return getDelegatedMicrosoftAccessToken(connection);
  if (connection.provider !== "google" || connection.authMode !== "delegated") {
    throw new MailboxAccessError("This mailbox must be connected with its supported authentication mode.");
  }
  const idKey = clientIdSecretKey(connection.provider);
  const secretKey = clientSecretSecretKey(connection.provider);
  const secrets = await getSecrets([idKey, secretKey]);
  const clientId = secrets.get(idKey);
  const clientSecret = secrets.get(secretKey);
  if (!clientId || !clientSecret || !connection.encryptedRefreshToken) {
    throw new MailboxCredentialsError("Google Workspace OAuth credentials are unavailable.");
  }
  let refreshToken: string;
  try {
    refreshToken = decryptSecret(connection.encryptedRefreshToken);
  } catch {
    throw new MailboxAccessError("Unable to read the Google Workspace refresh token.");
  }
  return googleWorkspaceProvider.refreshAccessToken(clientId, clientSecret, refreshToken);
}
