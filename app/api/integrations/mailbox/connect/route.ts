import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/server";
import { getSecret } from "@/lib/secrets/store";
import { googleWorkspaceProvider } from "@/lib/ingestion/providers/google-workspace";
import { clientIdSecretKey, microsoftTenantIdSecretKey } from "@/lib/mailbox/oauth-credentials";
import { getMicrosoftAuthorizationUrl } from "@/lib/mailbox/microsoft-delegated";

export async function GET(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || (session.user as { role: string }).role !== "admin") {
    return NextResponse.json({ error: "Only admins can connect a mailbox." }, { status: 403 });
  }

  const url = new URL(request.url);
  const provider = url.searchParams.get("provider");
  if (provider !== "google" && provider !== "microsoft") {
    return NextResponse.json({ error: "Choose a mailbox provider." }, { status: 400 });
  }

  const clientId = await getSecret(clientIdSecretKey(provider));
  if (!clientId) {
    return NextResponse.json({ error: `No OAuth client ID configured for ${provider}.` }, { status: 400 });
  }

  const state = randomUUID();
  const verifier = provider === "microsoft" ? randomBytes(32).toString("base64url") : "";
  const account = provider === "microsoft" ? url.searchParams.get("account") ?? "" : "";
  const redirectUri = `${url.origin}/api/integrations/mailbox/callback`;
  const authorizationUrl = provider === "microsoft"
    ? getMicrosoftAuthorizationUrl(
      (await getSecret(microsoftTenantIdSecretKey)) ?? undefined, clientId, redirectUri, state, verifier,
    )
    : googleWorkspaceProvider.getAuthorizationUrl(clientId, redirectUri, state);

  const response = NextResponse.redirect(authorizationUrl);
  response.cookies.set("mailbox_oauth_state", [provider, state, verifier, encodeURIComponent(account)].join(":"), {
    httpOnly: true,
    // Only literal "localhost" gets browsers' special-cased trustworthy-origin
    // treatment for a `secure` cookie over plain HTTP. Hardcoding `true` here
    // silently drops the cookie on 127.0.0.1, a LAN IP, or a .local dev
    // domain, producing a confusing "OAuth state mismatch" at the callback.
    // Base it on whether this request actually arrived over HTTPS instead.
    secure: url.protocol === "https:" || process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 600,
    path: "/",
  });
  return response;
}
