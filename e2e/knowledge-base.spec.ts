import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { user } from "@/lib/auth/schema";
import { kbEntries } from "@/lib/db/schema";
import { knowledgeBaseReadiness } from "@/lib/kb/entries";
import { waitForInteractive } from "./helpers/ui";

const adminEmail = "e2e-kb-admin@example.com";
const agentEmail = "e2e-kb-agent@example.com";
const password = "correct-horse-battery-staple";

test.describe("knowledge base", () => {
  test.beforeAll(async ({ baseURL }) => {
    // Sign up over HTTP rather than importing lib/auth/server directly — see
    // the note in e2e/login.spec.ts.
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
    await page.waitForURL("/dashboard");
  }

  test("an agent cannot reach the knowledge base", async ({ page }) => {
    await signIn(page, agentEmail);
    await expect(page.getByRole("link", { name: "Knowledge base" })).toHaveCount(0);

    await page.goto("/dashboard/knowledge-base");
    await expect(page).toHaveURL("/dashboard");
  });

  // No Azure OpenAI credentials are configured in the test database — they can
  // only be entered by a human through the AI Provider settings page, and
  // doing that here would mean mocking the provider inside an E2E test, which
  // defeats the point of testing the real stack. This exercises the blocked
  // path that exists today instead of faking a pass on the happy path.
  test("an admin without a configured AI provider is blocked from adding text articles", async ({
    page,
  }) => {
    const readiness = await knowledgeBaseReadiness();
    test.skip(
      readiness.ready,
      "An AI provider is configured in this environment; the blocked-article path doesn't apply here."
    );

    await signIn(page, adminEmail);
    await page.goto("/dashboard/knowledge-base");

    await expect(page.getByText("Configure a model provider to add and index articles.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add article" })).toBeDisabled();
  });

  test("an admin adds a free-form tag to the retrieval filter", async ({ page }) => {
    await signIn(page, adminEmail);
    await page.goto("/dashboard/knowledge-base");

    const actions = page.getByRole("button", { name: "Knowledge base actions" });
    await waitForInteractive(actions);
    await actions.click();
    await page.getByRole("menuitem", { name: "Test retrieval" }).click();
    const tagInput = page.getByRole("combobox", { name: "Filter by tags" });
    await tagInput.fill("warranty");
    await tagInput.press("Enter");

    await expect(page.getByText("warranty", { exact: true })).toBeVisible();
    await expect(tagInput).toHaveValue("");
  });

  test("an admin views the text of an article", async ({ page }) => {
    const [admin] = await db.select({ id: user.id }).from(user).where(eq(user.email, adminEmail));
    const title = `Seeded for preview ${randomUUID()}`;
    const content = "Article body text for the preview dialog.";
    await db.insert(kbEntries).values({
      title,
      sourceType: "article",
      status: "ready",
      content,
      uploadedByUserId: admin.id,
    });

    await signIn(page, adminEmail);
    await page.goto("/dashboard/knowledge-base");

    const row = page.getByRole("row", { name: new RegExp(title) });
    const actions = row.getByRole("button", { name: "Actions" });
    await waitForInteractive(actions);
    await actions.click();
    const contentResponse = page.waitForResponse((response) =>
      response.url().includes("/api/kb/entries/") && response.request().method() === "GET"
    );
    await page.getByRole("menuitem", { name: "View text" }).click();
    await contentResponse;

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(content)).toBeVisible();

    await db.delete(kbEntries).where(eq(kbEntries.title, title));
  });

  test("an admin deletes a text article", async ({ page }) => {
    const [admin] = await db.select({ id: user.id }).from(user).where(eq(user.email, adminEmail));
    const title = `Seeded for deletion ${randomUUID()}`;
    await db.insert(kbEntries).values({
      title,
      sourceType: "article",
      content: "Text article to delete.",
      status: "ready",
      uploadedByUserId: admin.id,
    });

    await signIn(page, adminEmail);
    await page.goto("/dashboard/knowledge-base");

    const row = page.getByRole("row", { name: new RegExp(title) });
    await expect(row).toBeVisible();

    const actions = row.getByRole("button", { name: "Actions" });
    await waitForInteractive(actions);
    await actions.click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Delete article" }).click();

    await expect(row).toHaveCount(0);
  });
});
