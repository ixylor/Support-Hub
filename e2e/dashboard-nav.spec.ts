import { test, expect } from "@playwright/test";
import { waitForInteractive } from "./helpers/ui";
import { seedCredentialAccount } from "./helpers/credential-account";

test("an admin sees the admin-only links", async ({ page }) => {
  const email = "e2e-admin@example.com";
  const password = "correct-horse-battery-staple";

  await seedCredentialAccount({ email, password, name: email, role: "admin" });

  await page.goto("/login");
  const emailInput = page.getByLabel("Email");
  await waitForInteractive(emailInput);
  await emailInput.fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page.getByRole("link", { name: "Knowledge base" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Imeld" })).toBeVisible();
  await expect(page.getByText("Beta", { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  const tabs = page.getByRole("navigation", { name: "Dashboard tabs" });
  await expect(tabs.getByRole("link", { name: "Knowledge" })).toBeVisible();
  const more = tabs.getByRole("button", { name: "More" });
  await waitForInteractive(more);
  await more.click();
  const sidebar = page.getByRole("dialog", { name: "Sidebar" });
  await expect(sidebar.getByRole("link", { name: "Knowledge base" })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Theme" })).toBeVisible();
  const account = sidebar.getByRole("button", { name: `Open account menu for ${email} (Admin)` });
  await expect(account).toBeVisible();
  await expect(account.getByText("Admin", { exact: true })).toBeVisible();
});
