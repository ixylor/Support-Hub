import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/server";
import { setSecrets } from "@/lib/secrets/store";
import { getSecrets } from "@/lib/secrets/store";
import type { MailboxProvider } from "@/lib/mailbox/connection";
import {
  clientIdSecretKey,
  clientSecretSecretKey,
  getConfiguredMailboxProviders,
  getMailboxCredentialHints,
  MAILBOX_OAUTH_PROVIDERS,
  microsoftTenantIdSecretKey,
} from "@/lib/mailbox/oauth-credentials";

async function requireAdminSession() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session || (session.user as { role: string }).role !== "admin") {
    return null;
  }
  return session;
}

export async function GET() {
  const session = await requireAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Only admins can view integration credentials." }, { status: 403 });
  }

  return NextResponse.json({
    configured: await getConfiguredMailboxProviders(),
    credentialHints: await getMailboxCredentialHints(),
  });
}

export async function POST(request: Request) {
  const session = await requireAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Only admins can edit integration credentials." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const { provider, clientId, clientSecret, tenantId } = (body ?? {}) as {
    provider?: unknown;
    clientId?: unknown;
    clientSecret?: unknown;
    tenantId?: unknown;
  };

  if (typeof provider !== "string" || !MAILBOX_OAUTH_PROVIDERS.includes(provider as MailboxProvider)) {
    return NextResponse.json(
      { error: `provider must be one of: ${MAILBOX_OAUTH_PROVIDERS.join(", ")}` },
      { status: 400 }
    );
  }
  const typedProvider = provider as MailboxProvider;
  const clientIdKey = clientIdSecretKey(typedProvider);
  const clientSecretKey = clientSecretSecretKey(typedProvider);
  const stored = await getSecrets([clientIdKey, clientSecretKey]);
  const nextClientId = typeof clientId === "string" && clientId.trim() !== ""
    ? clientId.trim()
    : stored.get(clientIdKey);
  const nextClientSecret = typeof clientSecret === "string" && clientSecret.trim() !== ""
    ? clientSecret
    : stored.get(clientSecretKey);
  if (!nextClientId) {
    return NextResponse.json({ error: "clientId is required." }, { status: 400 });
  }
  if (!nextClientSecret) {
    return NextResponse.json({ error: "clientSecret is required." }, { status: 400 });
  }

  const secrets = {
    [clientIdKey]: nextClientId,
    [clientSecretKey]: nextClientSecret,
  };
  if (typedProvider === "microsoft" && tenantId !== undefined) {
    if (typeof tenantId !== "string") {
      return NextResponse.json({ error: "Enter a valid Microsoft tenant ID or tenant domain." }, { status: 400 });
    }
    if (tenantId.trim() !== "" && !/^(?:[a-f\d-]{36}|[a-z\d-]+(?:\.[a-z\d-]+)+)$/i.test(tenantId.trim())) {
      return NextResponse.json({ error: "Enter a valid Microsoft tenant ID or tenant domain." }, { status: 400 });
    }
    if (tenantId.trim() !== "") secrets[microsoftTenantIdSecretKey] = tenantId.trim();
  }
  await setSecrets(secrets, session.user.id);

  return NextResponse.json({
    ok: true,
    configured: await getConfiguredMailboxProviders(),
    credentialHints: await getMailboxCredentialHints(),
  });
}
