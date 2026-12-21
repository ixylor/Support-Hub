import { createHash } from "node:crypto";
import { graphRequest, microsoftOAuthUrl, type MicrosoftCredentials } from "@/lib/ingestion/providers/microsoft-graph";
import { MailboxRequestError } from "./errors";

const scopes = "offline_access openid profile email User.Read Mail.ReadWrite Mail.ReadWrite.Shared Mail.Send Mail.Send.Shared";

export function microsoftSignInError(description: unknown, fallback: string, secrets: string[] = []): string {
  let detail = typeof description === "string" ? description.split(/\r\n|\r|\n/, 1)[0].trim() : "";
  for (const secret of secrets.filter((value) => typeof value === "string" && value.length > 0)) {
    detail = detail.replaceAll(secret, "[redacted]").replaceAll(encodeURIComponent(secret), "[redacted]");
  }
  return detail
    .replace(/(?:access_token|refresh_token|id_token|client_secret)\s*["']?\s*[:=]\s*["']?[^\s"'&,;]+/gi, "[redacted]")
    .replace(/\bBearer\s+[\w.~+/-]+=*/gi, "[redacted]")
    .replace(/\beyJ[\w.-]+/g, "[redacted]")
    .slice(0, 500) || fallback;
}

export class MicrosoftSignInError extends MailboxRequestError {
  constructor(message: string, status: number, readonly code?: string) {
    super(message, status);
  }
}

export function getMicrosoftAuthorizationUrl(
  tenantId: string | undefined, clientId: string, redirectUri: string, state: string, verifier: string,
): string {
  const url = new URL(microsoftOAuthUrl(tenantId, "authorize"));
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: scopes,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return url.href;
}

async function requestTokens(credentials: MicrosoftCredentials, grant: Record<string, string>) {
  const response = await fetch(microsoftOAuthUrl(credentials.tenantId, "token"), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      scope: scopes,
      ...grant,
    }),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  const body = await response.json().catch(() => null) as {
    access_token?: string;
    refresh_token?: string;
    error?: string;
    error_description?: string;
  } | null;
  if (!response.ok || typeof body?.access_token !== "string" || !body.access_token) {
    throw new MicrosoftSignInError(
      microsoftSignInError(body?.error_description, "Microsoft could not complete sign-in.", [
        credentials.clientSecret, grant.refresh_token, grant.code, grant.code_verifier,
        body?.access_token ?? "", body?.refresh_token ?? "",
      ]),
      response.status,
      body?.error,
    );
  }
  return { accessToken: body.access_token, refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : undefined };
}

export async function exchangeMicrosoftCode(
  credentials: MicrosoftCredentials, code: string, redirectUri: string, verifier: string,
) {
  const { accessToken, refreshToken } = await requestTokens(credentials, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  if (!refreshToken) throw new MicrosoftSignInError("Microsoft did not return a refresh token. Sign in again.", 422);

  const response = await graphRequest(
    "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", accessToken, "account lookup",
  );
  const { mail, userPrincipalName } = await response.json() as { mail?: string | null; userPrincipalName?: string };
  const mailboxAddress = (mail ?? userPrincipalName)?.trim();
  if (!mailboxAddress) throw new MicrosoftSignInError("Microsoft did not return an email address for this account.", 422);
  return { mailboxAddress, refreshToken };
}

export function refreshMicrosoftToken(credentials: MicrosoftCredentials, refreshToken: string) {
  return requestTokens(credentials, { grant_type: "refresh_token", refresh_token: refreshToken });
}
