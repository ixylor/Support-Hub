import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { waitForInteractive } from "./helpers/ui";
import { seedCredentialAccount } from "./helpers/credential-account";

const email = "e2e-agent@example.com";
const password = "correct-horse-battery-staple";

test.beforeAll(async () => {
  await seedCredentialAccount({ email, password, name: email });
});

test("refuses public email sign-up", async ({ request, baseURL }) => {
  const response = await request.post("/api/auth/sign-up/email", {
    headers: { Origin: baseURL! },
    data: { email: `e2e-signup-${randomUUID()}@example.com`, password, name: "Public Sign-up" },
  });

  expect(response.status()).toBe(400);
  expect(await response.json()).toMatchObject({ code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" });
});

test("signs in with email and password and reaches the dashboard", async ({ page }) => {
  await page.goto("/login");
  const emailInput = page.getByLabel("Email");
  await waitForInteractive(emailInput);
  await emailInput.fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL("/dashboard");
});

test("redirects unauthenticated visitors away from the dashboard", async ({ page }) => {
  await page.context().clearCookies();
  await page.goto("/dashboard");

  await expect(page).toHaveURL(/\/login/);
});
