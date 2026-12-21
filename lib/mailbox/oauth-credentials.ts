import type { MailboxProvider } from "./connection";
import { getSecrets } from "@/lib/secrets/store";

export const MAILBOX_OAUTH_PROVIDERS: readonly MailboxProvider[] = ["microsoft", "google"];
export const microsoftTenantIdSecretKey = "mailbox_oauth_microsoft_tenant_id";

export function clientIdSecretKey(provider: MailboxProvider): string {
  return `mailbox_oauth_${provider}_client_id`;
}

export function clientSecretSecretKey(provider: MailboxProvider): string {
  return `mailbox_oauth_${provider}_client_secret`;
}

export type ConfiguredMailboxProviders = Record<MailboxProvider | "microsoftApplication", boolean>;

export type MailboxCredentialHints = {
  microsoft: { clientId: string | null; tenantId: string | null };
  google: { clientId: string | null; tenantId: null };
};

export async function getConfiguredMailboxProviders(): Promise<ConfiguredMailboxProviders> {
  const microsoftKeys = [clientIdSecretKey("microsoft"), clientSecretSecretKey("microsoft")];
  const googleKeys = [clientIdSecretKey("google"), clientSecretSecretKey("google")];
  const secrets = await getSecrets([...microsoftKeys, ...googleKeys, microsoftTenantIdSecretKey]);
  const microsoft = microsoftKeys.every((key) => Boolean(secrets.get(key)));
  return {
    microsoft,
    microsoftApplication: microsoft && Boolean(secrets.get(microsoftTenantIdSecretKey)),
    google: googleKeys.every((key) => Boolean(secrets.get(key))),
  };
}

export async function getMailboxCredentialHints(): Promise<MailboxCredentialHints> {
  const microsoftClientIdKey = clientIdSecretKey("microsoft");
  const googleClientIdKey = clientIdSecretKey("google");
  const secrets = await getSecrets([microsoftClientIdKey, googleClientIdKey, microsoftTenantIdSecretKey]);
  return {
    microsoft: {
      clientId: secrets.get(microsoftClientIdKey) ?? null,
      tenantId: secrets.get(microsoftTenantIdSecretKey) ?? null,
    },
    google: {
      clientId: secrets.get(googleClientIdKey) ?? null,
      tenantId: null,
    },
  };
}
