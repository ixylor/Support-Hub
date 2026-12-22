import { expect, test } from "@playwright/test";
import { db } from "@/lib/db/client";
import { workflowSettings } from "@/lib/db/schema";
import { waitForInteractive } from "./helpers/ui";
import { seedCredentialAccount } from "./helpers/credential-account";

const adminEmail = "e2e-agents-admin@example.com";
const agentEmail = "e2e-agents-agent@example.com";
const password = "correct-horse-battery-staple";

test.describe("agents settings", () => {
  test.beforeAll(async () => {
    await seedCredentialAccount({ email: adminEmail, password, name: adminEmail, role: "admin" });
    await seedCredentialAccount({ email: agentEmail, password, name: agentEmail });
  });

  async function signIn(page: import("@playwright/test").Page, email: string) {
    await page.goto("/login");
    const emailInput = page.getByLabel("Email");
    await waitForInteractive(emailInput);
    await emailInput.fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/dashboard(?:\/setup)?$/);
  }

  test("an admin edits an agent prompt and sees the version increment", async ({ page }) => {
    await signIn(page, adminEmail);
    await page.goto("/dashboard/settings/agents");

    const triageLink = page.getByRole("link", { name: /triage/i });
    await waitForInteractive(triageLink);
    await triageLink.click();
    const triage = page.getByTestId("agent-card-triage");
    const before = Number((await triage.getByTestId("agent-prompt-version").innerText()).match(/\d+/)?.[0]);

    await triage.getByRole("textbox", { name: "Prompt" }).fill("A revised triage prompt. Revision " + (before + 1) + ".");
    await triage.getByRole("button", { name: "Save" }).click();

    await expect(triage.getByTestId("agent-prompt-version")).toHaveText(`Version ${before + 1}`);
  });

  test("the agents page is not reachable by a non-admin", async ({ page }) => {
    await signIn(page, agentEmail);
    await page.goto("/dashboard/settings/agents");

    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("the confidence floor is disabled while approval is required", async ({ page }) => {
    await signIn(page, adminEmail);
    await page.goto("/dashboard/settings/agents");

    const workflowSettingsButton = page.getByRole("button", { name: "Workflow settings" });
    await waitForInteractive(workflowSettingsButton);
    await workflowSettingsButton.click();
    const floor = page.getByLabel("Auto-approve above confidence");
    await expect(floor).toBeDisabled();

    await page.locator('label[for="requireApproval"]').click();
    await expect(floor).toBeEnabled();

    try {
      await page.getByRole("button", { name: "Save" }).first().click();
      await expect(page.getByTestId("workflow-status")).toHaveText("Saved.");
    } finally {
      await db.update(workflowSettings).set({
        isEnabled: true,
        requireApproval: true,
        autoSendMinConfidence: "0.8",
        updatedByUserId: null,
      });
    }
  });
});
