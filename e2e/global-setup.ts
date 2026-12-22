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

export default async function globalSetup(): Promise<void> {
  for (const email of AGENT_EMAILS) {
    await seedCredentialAccount({ email, password: PASSWORD, name: email });
  }
  for (const email of ADMIN_EMAILS) {
    await seedCredentialAccount({ email, password: PASSWORD, name: email, role: "admin" });
  }
}
