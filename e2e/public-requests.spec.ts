import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { eq } from "drizzle-orm";
import { user } from "@/lib/auth/schema";
import { db } from "@/lib/db/client";
import { mailboxConnections, tickets, webSubmissions, workflowRuns } from "@/lib/db/schema";
import { getBoss, QUEUES, stopBoss } from "@/lib/jobs/boss";

const runId = randomUUID();
let mailboxId: string;

test.beforeAll(async () => {
  const [owner] = await db.select({ id: user.id }).from(user).where(eq(user.email, "e2e-admin@example.com"));
  const [mailbox] = await db.insert(mailboxConnections).values({
    mailboxAddress: "support@" + runId + ".example.test",
    connectedByUserId: owner.id,
    authMode: "application",
    provider: "microsoft",
  }).returning({ id: mailboxConnections.id });
  mailboxId = mailbox.id;
});

test.afterAll(async () => {
  if (mailboxId) await db.delete(mailboxConnections).where(eq(mailboxConnections.id, mailboxId));
  await stopBoss();
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test("public requests at " + viewport.width + "×" + viewport.height, async ({ page }) => {
    const email = "public-" + viewport.width + "-" + runId + "@example.test";
    try {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Tell us what went wrong" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Team sign in" })).toHaveAttribute("href", "/login");
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);

      await page.getByLabel("Name", { exact: true }).fill("Test Customer");
      await page.getByLabel("Work email").fill(email);
      await page.getByLabel("Organisation").fill("Example company");
      await page.getByLabel("Subject").fill("Help signing in");
      await page.getByLabel("Describe the issue").fill("I cannot sign in after resetting my password.");
      const access = page.getByRole("radio", { name: "Access & login" });
      await access.check();
      await access.focus();
      await page.keyboard.press("ArrowRight");
      await expect(page.getByRole("radio", { name: "Audio, avatar & connection" })).toBeChecked();
      await page.keyboard.press("ArrowLeft");
      await expect(access).toBeChecked();
      await expect.poll(() => page.locator('input[name="token"]').evaluate((input: HTMLInputElement) =>
        Date.now() - Number(input.value.split(".")[0]))).toBeGreaterThan(3100);
      await page.getByRole("button", { name: "Submit issue" }).click();
      await expect(page.getByRole("heading", { name: "We have your message" })).toBeFocused();
      const [ticket] = await db.select().from(tickets).where(eq(tickets.requesterEmail, email));
      expect(ticket.source).toBe("web");
      await expect(page.getByText("Ticket reference")).toContainText(ticket.id.slice(0, 8).toUpperCase());
      await expect(page.getByText("We'll reply to " + email + ". Replies to that email go to the same request.")).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    } finally {
      const [ticket] = await db.select().from(tickets).where(eq(tickets.requesterEmail, email));
      if (ticket) {
        const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, ticket.id));
        if (run?.jobId) await (await getBoss()).deleteJob(QUEUES.workflowRun, run.jobId);
        await db.delete(tickets).where(eq(tickets.id, ticket.id));
      }
      await db.delete(webSubmissions).where(eq(webSubmissions.email, email));
    }
  });
}

test("dashboard redirects signed-out visitors to login", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
});
