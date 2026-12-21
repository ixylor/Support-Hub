import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getSecrets: vi.fn(),
  setSecrets: vi.fn(),
  getConfiguredMailboxProviders: vi.fn(),
  getMailboxCredentialHints: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/secrets/store", () => ({ getSecrets: mocks.getSecrets, setSecrets: mocks.setSecrets }));
vi.mock("@/lib/mailbox/oauth-credentials", () => ({
  MAILBOX_OAUTH_PROVIDERS: ["microsoft", "google"],
  clientIdSecretKey: (provider: string) => `mailbox_oauth_${provider}_client_id`,
  clientSecretSecretKey: (provider: string) => `mailbox_oauth_${provider}_client_secret`,
  microsoftTenantIdSecretKey: "mailbox_oauth_microsoft_tenant_id",
  getConfiguredMailboxProviders: mocks.getConfiguredMailboxProviders,
  getMailboxCredentialHints: mocks.getMailboxCredentialHints,
}));

import { POST } from "./route";

function request(body: unknown) {
  return new Request("http://localhost/api/settings/integrations/credentials", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/settings/integrations/credentials", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "admin-1", role: "admin" } });
    mocks.getSecrets.mockResolvedValue(new Map([
      ["mailbox_oauth_microsoft_client_id", "existing-client-id"],
      ["mailbox_oauth_microsoft_client_secret", "existing-client-secret"],
    ]));
    mocks.setSecrets.mockResolvedValue(undefined);
    mocks.getConfiguredMailboxProviders.mockResolvedValue({ microsoft: true, microsoftApplication: true, google: false });
    mocks.getMailboxCredentialHints.mockResolvedValue({
      microsoft: { clientId: "existing-client-id", tenantId: "tenant.example.com" },
      google: { clientId: null, tenantId: null },
    });
  });

  it("keeps the stored client ID and secret when only the tenant changes", async () => {
    const response = await POST(request({ provider: "microsoft", tenantId: "tenant.example.com" }));

    expect(response.status).toBe(200);
    expect(mocks.setSecrets).toHaveBeenCalledWith({
      mailbox_oauth_microsoft_client_id: "existing-client-id",
      mailbox_oauth_microsoft_client_secret: "existing-client-secret",
      mailbox_oauth_microsoft_tenant_id: "tenant.example.com",
    }, "admin-1");
  });

  it("rejects a blank secret when none is stored", async () => {
    mocks.getSecrets.mockResolvedValue(new Map([
      ["mailbox_oauth_google_client_id", "google-client-id"],
    ]));

    const response = await POST(request({ provider: "google", clientSecret: "" }));

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("clientSecret is required.");
    expect(mocks.setSecrets).not.toHaveBeenCalled();
  });
});
