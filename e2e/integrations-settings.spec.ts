import { test, expect } from "@playwright/test";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mailboxConnections } from "@/lib/db/schema";
import { capturePage, uiViewports, uiThemes, waitForInteractive } from "./helpers/ui";
import { user } from "@/lib/auth/schema";

const adminEmail = "e2e-integrations-admin@example.com";
const agentEmail = "e2e-integrations-agent@example.com";
const password = "correct-horse-battery-staple";

test.beforeAll(async ({ baseURL }) => {
  for (const email of [adminEmail, agentEmail]) {
    await fetch(`${baseURL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseURL! },
      body: JSON.stringify({ email, password, name: email }),
    }).catch(() => {
      // Already exists from a previous run — sign-in is what these tests verify anyway.
    });
  }

  await db.update(user).set({ role: "admin" }).where(eq(user.email, adminEmail));
});

async function signIn(page: import("@playwright/test").Page, email: string) {
  await page.goto("/login");
  const emailInput = page.getByLabel("Email");
  await waitForInteractive(emailInput);
  await emailInput.fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Wait for the post-sign-in redirect to complete before the caller navigates
  // again — otherwise a following page.goto can cancel the in-flight sign-in
  // request before the session cookie is set.
  await page.waitForURL(/\/dashboard(?:\/setup)?$/);
}

test("an agent cannot see or reach the integrations page", async ({ page }) => {
  await signIn(page, agentEmail);
  await expect(page.getByRole("link", { name: "Integrations" })).toHaveCount(0);

  await page.goto("/dashboard/settings/integrations");
  await expect(page).toHaveURL("/dashboard");
});

test("an admin saves OAuth credentials and can then start a connection", async ({ page, baseURL }) => {
  await signIn(page, adminEmail);
  await page.goto("/dashboard/settings/integrations");

  await page.getByRole("button", { name: "Integration settings" }).click();
  await page.getByRole("menuitem", { name: "Configure credentials" }).click();
  await page.getByLabel("Client ID", { exact: true }).fill("test-client-id");
  await page.getByLabel("Client secret", { exact: true }).fill("test-client-secret");
  await page.getByRole("button", { name: "Save credentials" }).click();

  await expect(page.getByText("Saved.")).toBeVisible();
  await expect(page.getByText(`${baseURL}/api/integrations/mailbox/callback`, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Connect mailbox" }).click();
  await expect(page.getByRole("link", { name: "Sign in with Microsoft" })).toBeVisible();
});

test("responsive integration mailbox list", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const [admin] = await db.select({ id: user.id }).from(user).where(eq(user.email, adminEmail));
  const [mailbox] = await db.insert(mailboxConnections).values({
    mailboxAddress: "support-team@example.com", provider: "microsoft", authMode: "application",
    connectedByUserId: admin.id, status: "disconnected", sendMode: "draft",
  }).returning({ id: mailboxConnections.id });
  try {
    await signIn(page, adminEmail);
    for (const viewport of uiViewports) {
      await page.setViewportSize(viewport);
      for (const theme of uiThemes) {
        await page.context().addCookies([{ name: "theme", value: theme, url: baseURL! }]);
        await capturePage(page, "/dashboard/settings/integrations", "integrations", viewport, theme, "Integrations");
        await expect(page.getByText("support-team@example.com", { exact: true }).filter({ visible: true })).toBeVisible();
      }
    }
  } finally {
    await db.delete(mailboxConnections).where(eq(mailboxConnections.id, mailbox.id));
  }
});
