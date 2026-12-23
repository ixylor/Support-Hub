import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { user } from "@/lib/auth/schema";
import { ticketApprovals, ticketMessages } from "@/lib/db/schema";
import { seedTicketWithPendingSendApproval } from "./helpers/workflow";
import { waitForInteractive } from "./helpers/ui";

const adminEmail = "e2e-tickets-admin@example.com";
const password = "correct-horse-battery-staple";

async function signIn(page: import("@playwright/test").Page) {
  await page.goto("/login");
  const emailInput = page.getByLabel("Email");
  await waitForInteractive(emailInput);
  await emailInput.fill(adminEmail);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/dashboard(?:\/setup)?$/);
}

async function adminId(): Promise<string> {
  const [admin] = await db.select({ id: user.id }).from(user).where(eq(user.email, adminEmail));
  return admin.id;
}

test("a reviewer can edit a draft and sees why sending is unavailable", async ({ page }) => {
  const { ticketId, teardown } = await seedTicketWithPendingSendApproval(await adminId());

  try {
    await signIn(page);
    await page.goto(`/dashboard/tickets/${ticketId}`);

    const panel = page.getByTestId("approval-panel");
    const reply = panel.getByRole("textbox", { name: "Reply" });
    await expect(reply).toContainText("Reset your password.");
    const actions = page.getByRole("button", { name: "Ticket actions" });
    await waitForInteractive(actions);
    await actions.click();
    await expect(page.getByRole("menuitem", { name: /run workflow/i })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(panel).toBeVisible();

    await reply.press("Control+a");
    await panel.getByRole("toolbar", { name: "Reply formatting" }).getByRole("button", { name: "Bold" }).click();
    await expect(reply.locator("strong")).toHaveText("Reset your password.");
    await expect(panel.getByRole("button", { name: "Send edited reply", exact: true })).toBeDisabled();
    await reply.fill("Try a password reset from the sign-in page.");
    await expect(reply).toHaveText("Try a password reset from the sign-in page.");
    await expect(panel.getByRole("button", { name: "Send edited reply", exact: true })).toBeDisabled();
    await expect(panel).toContainText("The mailbox that received this ticket is disconnected.");
  } finally {
    await teardown();
  }
});

test("rejecting requires a note", async ({ page }) => {
  const { ticketId, teardown } = await seedTicketWithPendingSendApproval(await adminId());

  try {
    await signIn(page);
    await page.goto(`/dashboard/tickets/${ticketId}`);

    const panel = page.getByTestId("approval-panel");
    const askForChanges = panel.getByRole("button", { name: "Ask for changes" });
    await waitForInteractive(askForChanges);
    await askForChanges.click();
    await expect(panel.getByRole("button", { name: "Send back" })).toBeDisabled();
    await expect(panel).toContainText("Add a note explaining what was wrong.");
  } finally {
    await teardown();
  }
});
test("renders HTML safely, keeps the draft across refresh intervals, and shows consumed review outcomes", async ({ page }) => {
  const reviewerId = await adminId();
  const [reviewer] = await db.select({ name: user.name }).from(user).where(eq(user.id, reviewerId));
  const { ticketId, approvalId, teardown } = await seedTicketWithPendingSendApproval(reviewerId);
  try {
    await db.update(ticketMessages).set({
      bodyHtml: '<p><strong>HTML email</strong></p><p><a href="https://example.test/instructions">Instructions</a></p><div class="gmail_quote">Hidden history</div>',
    }).where(eq(ticketMessages.ticketId, ticketId));
    await db.update(ticketApprovals).set({
      status: "superseded", decision: "approve", decidedByUserId: reviewerId, decidedAt: new Date(),
    }).where(eq(ticketApprovals.id, approvalId));

    await signIn(page);
    await page.clock.install();
    await page.goto(`/dashboard/tickets/${ticketId}`);
    const iframe = page.locator('iframe[title="Email from customer@example.com"]');
    await expect(iframe).toHaveAttribute("sandbox", "");
    await expect(iframe.contentFrame().locator("strong")).toHaveText("HTML email");
    await expect(iframe.contentFrame().getByText("Hidden history")).toHaveCount(0);
    await page.context().route("https://example.test/instructions", (route) => route.fulfill({ body: "Instructions page." }));
    const popup = page.waitForEvent("popup");
    const instructionsLink = page.getByRole("link", { name: "Instructions" });
    await waitForInteractive(instructionsLink);
    await instructionsLink.click();
    const instructions = await popup;
    await expect(instructions).toHaveURL("https://example.test/instructions");
    await instructions.close();
    await page.getByRole("button", { name: "Show quoted text" }).click();
    await expect(page.frameLocator('iframe[title="Quoted email history"]').getByText("Hidden history")).toBeVisible();

    const button = page.getByRole("button", { name: "Draft with agent" });
    let finishDraft!: () => void;
    const holdDraft = new Promise<void>((resolve) => { finishDraft = resolve; });
    await page.route(`**/api/tickets/${ticketId}/reply`, async (route) => {
      await holdDraft;
      await route.fulfill({ json: { body: "A prepared draft." } });
    });
    await button.click();
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute("aria-busy", "true");
    finishDraft();

    const reply = page.getByRole("textbox", { name: "Manual reply" });
    await expect(reply).toHaveText("A prepared draft.");
    await reply.fill("My unsent reply");
    const refreshes: string[] = [];
    page.on("request", (request) => {
      if (request.headers().rsc === "1" && request.url().includes(ticketId)) refreshes.push(request.url());
    });
    await page.clock.fastForward(16_000);
    await expect(reply).toHaveText("My unsent reply");
    expect(refreshes).toEqual([]);

    await page.getByRole("button", { name: "Details", exact: true }).click();
    await page.locator("summary").filter({ hasText: /^Activity$/ }).click();
    await expect(page.getByText(`Approved by ${reviewer.name}`, { exact: true })).toBeVisible();
    await expect(reply).toHaveText("My unsent reply");

    await reply.clear();
    await page.getByRole("button", { name: "Set a priority" }).click();
    const prioritySearch = page.getByPlaceholder("Search priority...");
    await prioritySearch.fill("Urgent");
    // A refresh may start between clearing the reply and opening the picker.
    await page.waitForLoadState("networkidle");
    refreshes.length = 0;
    await page.clock.fastForward(16_000);
    await expect(prioritySearch).toHaveValue("Urgent");
    expect(refreshes).toEqual([]);
  } finally {
    await teardown();
  }
});
