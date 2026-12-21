import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/lib/auth/server";
import { getSecret } from "@/lib/secrets/store";
import { googleWorkspaceProvider } from "@/lib/ingestion/providers/google-workspace";
import {
  connectMailbox,
  connectMicrosoftMailbox,
  MailboxAlreadyConnectedError,
} from "@/lib/mailbox/connection";
import { clientIdSecretKey, clientSecretSecretKey } from "@/lib/mailbox/oauth-credentials";
import { getMicrosoftCredentials } from "@/lib/mailbox/access-token";
import { MailboxAccessError, MailboxRequestError } from "@/lib/mailbox/errors";
import { exchangeMicrosoftCode, microsoftSignInError } from "@/lib/mailbox/microsoft-delegated";

function backToIntegrations(origin: string, error?: string) {
  const destination = new URL("/dashboard/settings/integrations", origin);
  if (error) destination.searchParams.set("error", error);
  const response = NextResponse.redirect(destination);
  response.cookies.delete("mailbox_oauth_state");
  return response;
}

export async function GET(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || (session.user as { role: string }).role !== "admin") {
    return NextResponse.json({ error: "Only admins can connect a mailbox." }, { status: 403 });
  }

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");
  const cookieValue = request.cookies.get("mailbox_oauth_state")?.value;

  if (!returnedState || !cookieValue) {
    return NextResponse.json({ error: "Missing OAuth state." }, { status: 400 });
  }

  const [provider, expectedState, verifier, encodedAccount] = cookieValue.split(":");
  if (returnedState !== expectedState || (provider !== "google" && provider !== "microsoft")) {
    return NextResponse.json({ error: "OAuth state mismatch." }, { status: 400 });
  }

  const callbackError = url.searchParams.get("error");
  if (callbackError) {
    const fallback = callbackError === "access_denied"
      ? "Sign-in was cancelled or access was denied."
      : "The mailbox provider could not complete sign-in.";
    return backToIntegrations(url.origin, microsoftSignInError(url.searchParams.get("error_description"), fallback));
  }
  if (!code) return backToIntegrations(url.origin, "The mailbox provider did not return an authorization code.");

  const redirectUri = `${url.origin}/api/integrations/mailbox/callback`;
  if (provider === "microsoft") {
    if (!verifier) return backToIntegrations(url.origin, "Microsoft sign-in expired. Start sign-in again.");
    try {
      const tokens = await exchangeMicrosoftCode(await getMicrosoftCredentials("delegated"), code, redirectUri, verifier);
      if (encodedAccount && tokens.mailboxAddress.toLowerCase() !== decodeURIComponent(encodedAccount).toLowerCase()) {
        return backToIntegrations(url.origin, "Choose the Microsoft account that originally connected this mailbox.");
      }
      await connectMicrosoftMailbox({ ...tokens, connectedByUserId: session.user.id });
    } catch (error) {
      const message = error instanceof MailboxRequestError || error instanceof MailboxAccessError ||
        error instanceof MailboxAlreadyConnectedError
        ? microsoftSignInError(error.message, "Microsoft could not complete sign-in.")
        : "Microsoft could not complete sign-in. Please try again.";
      return backToIntegrations(url.origin, message);
    }
    return backToIntegrations(url.origin);
  }

  const clientId = await getSecret(clientIdSecretKey(provider));
  const clientSecret = await getSecret(clientSecretSecretKey(provider));
  if (!clientId || !clientSecret) {
    return NextResponse.json({ error: `No OAuth credentials configured for ${provider}.` }, { status: 400 });
  }

  const tokens = await googleWorkspaceProvider.exchangeCodeForTokens(
    clientId,
    clientSecret,
    code,
    redirectUri
  );

  try {
    await connectMailbox({
      provider,
      mailboxAddress: tokens.mailboxAddress,
      refreshToken: tokens.refreshToken,
      connectedByUserId: session.user.id,
    });
  } catch (error) {
    if (error instanceof MailboxAlreadyConnectedError) {
      return backToIntegrations(url.origin, "mailbox_already_connected");
    }
    throw error;
  }

  return backToIntegrations(url.origin);
}
