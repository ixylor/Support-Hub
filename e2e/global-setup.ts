import { request, type FullConfig } from "@playwright/test";
import { seedCredentialAccount } from "./helpers/credential-account";

// Seed shared accounts before workers start, including accounts used by specs
// that read existing users without signing in.
const PASSWORD = "correct-horse-battery-staple";

const AGENT_EMAILS = [
  "e2e-agent@example.com",
  "e2e-integrations-agent@example.com",
  "e2e-kb-agent@example.com",
  "e2e-tickets-agent@example.com",
  "e2e-tickets-other-agent@example.com",
  "e2e-agents-agent@example.com",
];

const ADMIN_EMAILS = [
  "e2e-admin@example.com",
  "e2e-integrations-admin@example.com",
  "e2e-kb-admin@example.com",
  "e2e-tickets-admin@example.com",
  "e2e-agents-admin@example.com",
  "e2e-email-admin@example.com",
];

export default async function globalSetup(config: FullConfig): Promise<void> {
  for (const email of AGENT_EMAILS) {
    await seedCredentialAccount({ email, password: PASSWORD, name: email });
  }
  for (const email of ADMIN_EMAILS) {
    await seedCredentialAccount({ email, password: PASSWORD, name: email, role: "admin" });
  }

  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error("The test server URL is missing.");
  const client = await request.newContext({ baseURL, timeout: 120_000 });
  const missingId = crypto.randomUUID();
  const ticketApi = `/api/tickets/${missingId}`;

  try {
    for (const path of ["/", "/login"]) {
      const response = await client.get(path);
      if (!response.ok()) throw new Error(`Could not warm ${path} (${response.status()}).`);
    }
    const session = await client.post("/api/auth/sign-in/email", {
      headers: { Origin: baseURL },
      data: { email: ADMIN_EMAILS[0], password: PASSWORD },
    });
    if (!session.ok()) throw new Error(`Warmup sign-in failed (${session.status()}).`);

    for (const path of [
      "/dashboard",
      "/dashboard/setup",
      "/dashboard/tickets",
      "/dashboard/analytics",
      "/dashboard/knowledge-base",
      "/dashboard/settings/account",
      "/dashboard/settings/users",
      "/dashboard/settings/agents",
      "/dashboard/settings/agents/triage",
      "/dashboard/settings/ai-provider",
      "/dashboard/settings/integrations",
      "/api/tickets/activity",
      "/api/users/search?q=agent",
      "/api/settings/agents",
    ]) {
      const response = await client.get(path);
      if (!response.ok()) throw new Error(`Could not warm ${path} (${response.status()}).`);
    }

    const readerPath = `/dashboard/tickets/${missingId}`;
    const reader = await client.get(readerPath);
    if (!reader.ok() && reader.status() !== 404) {
      throw new Error(`Could not warm ${readerPath} (${reader.status()}).`);
    }

    // Load route modules without performing the writes exercised by the specs.
    for (const path of [
      "/api/public/requests",
      "/api/theme",
      "/api/settings/workflow",
      "/api/settings/integrations/credentials",
      "/api/kb/entries",
      `/api/kb/entries/${missingId}`,
      ticketApi,
      `${ticketApi}/assign`,
      `${ticketApi}/run`,
      `${ticketApi}/reply`,
      `${ticketApi}/approvals/${missingId}`,
      `/api/messages/${missingId}/inline-picture`,
      `/api/attachments/${missingId}`,
    ]) {
      const response = await client.fetch(path, { method: "OPTIONS" });
      if (!response.ok()) throw new Error(`Could not warm ${path} (${response.status()}).`);
    }
  } finally {
    await client.dispose();
  }
}
