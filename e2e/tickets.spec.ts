import { test, expect } from "@playwright/test";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { user } from "@/lib/auth/schema";
import {
  kbEntries,
  mailboxConnections,
  ticketApprovals,
  ticketAssignments,
  ticketMessages,
  tickets,
  workflowRuns,
} from "@/lib/db/schema";

import { capturePage, uiViewports, uiThemes, waitForInteractive } from "./helpers/ui";
import { seedCredentialAccount } from "./helpers/credential-account";
import { replyDocumentFromText } from "@/lib/mail/reply-document";

const agentEmail = "e2e-tickets-agent@example.com";
const otherAgentEmail = "e2e-tickets-other-agent@example.com";
const adminEmail = "e2e-tickets-admin@example.com";
const password = "correct-horse-battery-staple";

test.beforeAll(async () => {
  await seedCredentialAccount({ email: adminEmail, password, name: adminEmail, role: "admin" });
  await seedCredentialAccount({ email: agentEmail, password, name: agentEmail });
  await seedCredentialAccount({ email: otherAgentEmail, password, name: otherAgentEmail });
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

async function userIdFor(email: string): Promise<string> {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
  return row.id;
}

// Seeds a mailbox connection plus tickets, and hands back a teardown that
// removes everything it created.
async function seedTickets(
  specs: { subject: string; assignTo?: string | null; withMessages?: boolean; mailboxAddress?: string }[]
) {
  const connectedBy = await userIdFor(adminEmail);
  const addresses = [...new Set(specs.map((spec) => spec.mailboxAddress ?? "support@example.com"))];
  const connections = await db.insert(mailboxConnections).values(addresses.map((mailboxAddress) => ({
    provider: "microsoft" as const, mailboxAddress, authMode: "application" as const,
    connectedByUserId: connectedBy, status: "disconnected" as const,
  }))).returning({ id: mailboxConnections.id, mailboxAddress: mailboxConnections.mailboxAddress });
  const connectionByAddress = new Map(connections.map((connection) => [connection.mailboxAddress, connection.id]));

  const ticketIds: string[] = [];
  for (const spec of specs) {
    const [ticket] = await db
      .insert(tickets)
      .values({
        subject: spec.subject,
        requesterEmail: "customer@example.com",
        status: "new",
        mailboxConnectionId: connectionByAddress.get(spec.mailboxAddress ?? "support@example.com")!,
        providerThreadId: crypto.randomUUID(),
        assignedToUserId: spec.assignTo ?? null,
      })
      .returning({ id: tickets.id });
    ticketIds.push(ticket.id);

    if (spec.withMessages) {
      await db.insert(ticketMessages).values([
        {
          ticketId: ticket.id,
          direction: "inbound",
          senderEmail: "customer@example.com",
          body: "I can't log in, it says my password is wrong.",
          providerMessageId: crypto.randomUUID(),
          sentAt: new Date("2026-09-18T09:00:00Z"),
        },
        {
          ticketId: ticket.id,
          direction: "outbound",
          senderEmail: "agent@example.com",
          body: "Thanks for reaching out, let's reset your password.",
          providerMessageId: crypto.randomUUID(),
          sentAt: new Date("2026-09-18T09:30:00Z"),
        },
      ]);
    }
  }

  async function teardown() {
    await db.delete(ticketMessages).where(inArray(ticketMessages.ticketId, ticketIds));
    await db.delete(ticketAssignments).where(inArray(ticketAssignments.ticketId, ticketIds));
    await db.delete(tickets).where(inArray(tickets.id, ticketIds));
    await db.delete(mailboxConnections).where(inArray(mailboxConnections.id, connections.map((connection) => connection.id)));
  }

  return { ticketIds, teardown };
}

test("an agent with no assigned tickets sees the empty state", async ({ page }) => {
  await signIn(page, agentEmail);
  await page.goto("/dashboard/tickets");

  await expect(page.getByText("Tickets appear here once an admin assigns one to you.")).toBeVisible();
});

test("an agent can view the message thread of a ticket assigned to them", async ({ page }) => {
  const agentId = await userIdFor(agentEmail);
  const { teardown } = await seedTickets([
    { subject: "Cannot log in to my account", assignTo: agentId, withMessages: true },
  ]);

  try {
    await signIn(page, agentEmail);
    await page.goto("/dashboard/tickets");

    const ticketLink = page.getByRole("link", { name: "Cannot log in to my account" });
    await waitForInteractive(ticketLink);
    await ticketLink.click();

    await page.getByRole("button", { name: /customer@example.com.*Customer/, expanded: false }).click();
    const emailRegion = page.getByRole("region", { name: "Email", exact: true });
    await expect(emailRegion.getByText("I can't log in, it says my password is wrong.")).toBeVisible();
    await expect(
      emailRegion.getByText("Thanks for reaching out, let's reset your password.")
    ).toBeVisible();
  } finally {
    await teardown();
  }
});

test("the ticket thread shows Outlook delivery and reveals an edited reply's original draft", async ({ page }) => {
  const { ticketIds: [ticketId], teardown } = await seedTickets([{ subject: "Outlook delivery" }]);
  try {
    const replies = [
      { body: "Awaiting send", delivery: "drafted", sentVia: "support_hub" },
      { body: "Final wording", draftBody: "Draft wording", delivery: "sent", sentVia: "outlook" },
      { body: "Sent directly", delivery: "sent", sentVia: "support_hub" },
      { body: "Removed in Outlook", delivery: "discarded", sentVia: "support_hub" },
    ] as const;
    await db.insert(ticketMessages).values(replies.map((message, index): typeof ticketMessages.$inferInsert => ({
      ...message, ticketId, direction: "outbound", senderEmail: "support@example.com", providerMessageId: crypto.randomUUID(),
      // Equal times would order the messages by random id, and the last one opens by default.
      sentAt: new Date(Date.UTC(2026, 8, 18, 9, index)),
    })));

    await signIn(page, adminEmail);
    await page.goto("/dashboard/tickets/" + ticketId);
    for (const label of ["Saved as draft in Outlook", "Sent from Outlook", "Sent", "Draft discarded"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    const sentFromOutlook = page.getByRole("button", { name: /Sent from Outlook/ });
    await waitForInteractive(sentFromOutlook);
    await sentFromOutlook.click();
    await expect(page.getByText("Final wording")).toBeVisible();
    await expect(page.getByText("Draft wording")).toBeHidden();
    await page.getByRole("button", { name: /Edited in Outlook.*Show original draft/ }).click();
    await expect(page.getByText("Draft wording")).toBeVisible();
    await page.getByRole("button", { name: /Edited in Outlook.*Hide original draft/ }).click();
    await expect(page.getByText("Draft wording")).toBeHidden();
  } finally {
    await teardown();
  }
});

test("an agent sees only their own tickets, not unassigned or other agents' ones", async ({
  page,
}) => {
  const agentId = await userIdFor(agentEmail);
  const otherAgentId = await userIdFor(otherAgentEmail);
  const { teardown } = await seedTickets([
    { subject: "Mine to handle", assignTo: agentId },
    { subject: "Belongs to someone else", assignTo: otherAgentId },
    { subject: "Still in the queue", assignTo: null },
  ]);

  try {
    await signIn(page, agentEmail);
    await page.goto("/dashboard/tickets");

    await expect(page.getByRole("link", { name: "Mine to handle" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Belongs to someone else" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Still in the queue" })).toHaveCount(0);
  } finally {
    await teardown();
  }
});

test("an agent who navigates straight to another agent's ticket gets a 404", async ({ page }) => {
  const otherAgentId = await userIdFor(otherAgentEmail);
  const { ticketIds, teardown } = await seedTickets([
    { subject: "Belongs to someone else", assignTo: otherAgentId },
  ]);

  try {
    await signIn(page, agentEmail);
    await page.goto(`/dashboard/tickets/${ticketIds[0]}`);

    await expect(page.getByText("Belongs to someone else")).toHaveCount(0);
    await expect(page.getByText("This page could not be found.")).toBeVisible();
  } finally {
    await teardown();
  }
});

test("an admin sees every ticket and can filter down to the unassigned queue", async ({ page }) => {
  const agentId = await userIdFor(agentEmail);
  const { teardown } = await seedTickets([
    { subject: "Already owned", assignTo: agentId },
    { subject: "Still in the queue", assignTo: null },
  ]);

  try {
    await signIn(page, adminEmail);
    await page.goto("/dashboard/tickets");

    await expect(page.getByRole("link", { name: "Already owned" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Still in the queue" })).toBeVisible();

    const filters = page.getByRole("button", { name: "Filters" });
    await waitForInteractive(filters);
    await filters.click();
    await page.getByLabel("Assignment").selectOption("unassigned");
    await page.getByRole("button", { name: "Apply filters" }).click();

    await expect(page.getByRole("link", { name: "Still in the queue" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Already owned" })).toHaveCount(0);
  } finally {
    await teardown();
  }
});

test("an admin can see mailbox badges and narrow the list by mailbox", async ({ page }) => {
  const { teardown } = await seedTickets([
    { subject: "Support mailbox ticket", mailboxAddress: "support@example.com" },
    { subject: "Personal mailbox ticket", mailboxAddress: "personal@example.com" },
  ]);

  try {
    await signIn(page, adminEmail);
    await page.goto("/dashboard/tickets");
    await expect(page.getByTestId("ticket-row").filter({ visible: true }).filter({ hasText: "Support mailbox ticket" }).getByTestId("ticket-mailbox")).toHaveText("support@example.com");
    await expect(page.getByTestId("ticket-row").filter({ visible: true }).filter({ hasText: "Personal mailbox ticket" }).getByTestId("ticket-mailbox")).toHaveText("personal@example.com");
    const mailbox = page.getByRole("combobox", { name: "Mailbox", exact: true });
    await waitForInteractive(mailbox);
    await expect(async () => {
      await mailbox.selectOption({ label: "personal@example.com" });
      await expect(page).toHaveURL(/mailbox=/, { timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    await expect(page.getByRole("link", { name: "Personal mailbox ticket" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Support mailbox ticket" })).toHaveCount(0);
    await page.getByRole("link", { name: "Personal mailbox ticket" }).click();
    await page.getByRole("button", { name: "Details", exact: true }).click();
    const details = page.getByRole("complementary", { name: "Ticket details" });
    await details.locator("summary").filter({ hasText: "Mailbox and source" }).click();
    await expect(details.getByTestId("ticket-mailbox")).toHaveText("personal@example.com");
  } finally {
    await teardown();
  }
});

test("an admin assigns a ticket from the list and the agent then sees it", async ({ page }) => {
  const { ticketIds, teardown } = await seedTickets([{ subject: "Needs an owner", assignTo: null }]);

  try {
    await signIn(page, adminEmail);
    await page.goto("/dashboard/tickets");

    const row = page.getByTestId("ticket-row").filter({ hasText: "Needs an owner" });
    const checkbox = row.getByRole("checkbox");
    await waitForInteractive(checkbox);
    await checkbox.check();
    await page.getByRole("button", { name: "Choose assignee" }).click();
    await page.getByPlaceholder("Search people...").fill(agentEmail);
    await page.getByRole("option", { name: agentEmail }).click();
    await page.getByRole("button", { name: "Assign", exact: true }).click();
    await row.getByRole("link", { name: "Needs an owner" }).click();
    await expect(page.getByRole("button", { name: `Assigned to ${agentEmail}. Change.` })).toBeVisible();

    // And the agent can now reach it, which is the point of assigning.
    await signIn(page, agentEmail);
    await page.goto(`/dashboard/tickets/${ticketIds[0]}`);
    await expect(page.getByRole("heading", { name: "Needs an owner" })).toBeVisible();
  } finally {
    await teardown();
  }
});

test("an admin sets a priority from the reader without disturbing the assignee", async ({ page }) => {
  const agentId = await userIdFor(agentEmail);
  const { teardown } = await seedTickets([{ subject: "Needs triage", assignTo: agentId }]);

  try {
    await signIn(page, adminEmail);
    await page.goto("/dashboard/tickets");

    const ticketLink = page.getByRole("link", { name: "Needs triage" });
    await waitForInteractive(ticketLink);
    await ticketLink.click();
    const row = page.getByRole("group", { name: "Ticket properties" });
    await row.getByRole("button", { name: "Set a priority" }).click();
    await page.getByPlaceholder("Search priority...").fill("Urgent");
    await page.getByRole("option", { name: "Urgent" }).click();

    await expect(row.getByRole("button", { name: "Priority Urgent. Change." })).toBeVisible();
    await expect(
      row.getByRole("button", { name: `Assigned to ${agentEmail}. Change.` })
    ).toBeVisible();
  } finally {
    await teardown();
  }
});

test("an agent cannot assign: the ticket page shows no assign control", async ({ page }) => {
  const agentId = await userIdFor(agentEmail);
  const { ticketIds, teardown } = await seedTickets([
    { subject: "Mine to handle", assignTo: agentId },
  ]);

  try {
    await signIn(page, agentEmail);
    await page.goto(`/dashboard/tickets/${ticketIds[0]}`);

    const detailsButton = page.getByRole("button", { name: "Details", exact: true });
    await waitForInteractive(detailsButton);
    await detailsButton.click();
    await expect(page.getByRole("heading", { name: "Properties" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Assign this ticket" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Assigned to .*Change/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Reassign" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Assign" })).toHaveCount(0);
  } finally {
    await teardown();
  }
});

test("queued workflow state disables ticket actions", async ({ page }) => {
  test.setTimeout(60_000);
  const { ticketIds: [ticketId], teardown } = await seedTickets([{ subject: "Queued ticket", withMessages: true }]);
  try {
    const [inbound] = await db.select({ id: ticketMessages.id }).from(ticketMessages)
      .where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.direction, "inbound")));
    const queuedRun = { ticketId, inboundMessageId: inbound.id, trigger: "manual" } as const;
    const [run] = await db.insert(workflowRuns).values(queuedRun).returning({ id: workflowRuns.id });

    await signIn(page, adminEmail);
    await page.goto(`/dashboard/tickets/${ticketId}`);
    const reader = page.getByRole("region", { name: "Email", exact: true });
    const processing = reader.getByRole("group", { name: "Background processing" });
    const reply = reader.getByRole("textbox", { name: "Manual reply" });
    await expect(processing.getByRole("heading", { name: "Working on this email" })).toBeVisible();
    await expect(reader.getByTestId("ticket-status")).toHaveText("Processing");
    await expect(reply).toBeHidden();
    const actions = page.getByRole("button", { name: "Ticket actions" });
    await waitForInteractive(actions);
    await actions.click();
    await expect(page.getByRole("menuitem", { name: /run workflow/i })).toHaveCount(0);

    await db.delete(workflowRuns).where(eq(workflowRuns.id, run.id));
    await page.reload();
    await waitForInteractive(reader.getByRole("toolbar", { name: "Reply formatting" }).getByRole("button", { name: "Bold" }));
    await reply.fill("Keep this reply.");
    await db.insert(workflowRuns).values(queuedRun);
    await expect(processing).toBeVisible({ timeout: 25_000 });
    await expect(reply).toBeVisible();
    await expect(reply).toHaveText("Keep this reply.");
    await expect(reader.getByRole("button", { name: "Draft with agent" })).toBeDisabled();
    await expect(reader.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  } finally {
    await teardown();
  }
});

test("responsive ticket screens and dashboard pages", async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const { ticketIds: [reviewId, openId], teardown } = await seedTickets([
    { subject: "Can't hear the avatar in my role play", withMessages: true, mailboxAddress: "support@example.com" },
    { subject: "How do I invite a teammate to my workspace?", withMessages: true, mailboxAddress: "training@example.com" },
  ]);
  let articleId: string | undefined;
  try {
    const [article] = await db.insert(kbEntries).values({
      title: "Troubleshoot audio in a role play", sourceType: "article", content: "Check the browser sound permission and the selected audio output.",
      tags: ["Technical"], status: "ready", uploadedByUserId: await userIdFor(adminEmail),
    }).returning({ id: kbEntries.id });
    articleId = article.id;
    await db.update(tickets).set({ status: "pending_review", priority: "high", category: "technical" }).where(eq(tickets.id, reviewId));
    await db.update(tickets).set({ priority: "medium", category: "general" }).where(eq(tickets.id, openId));
    const now = Date.now();
    await db.update(ticketMessages).set({ sentAt: new Date(now - 2 * 60_000),
      body: "I can hear the intro, but there is no sound once the avatar starts speaking." })
      .where(and(eq(ticketMessages.ticketId, reviewId), eq(ticketMessages.direction, "inbound")));
    await db.delete(ticketMessages).where(and(eq(ticketMessages.ticketId, reviewId), eq(ticketMessages.direction, "outbound")));
    await db.update(ticketMessages).set({ sentAt: new Date(now - 70 * 60_000),
      body: "I’ve set up the workspace. How do I give a teammate access?" })
      .where(and(eq(ticketMessages.ticketId, openId), eq(ticketMessages.direction, "inbound")));
    await db.update(ticketMessages).set({ sentAt: new Date(now - 65 * 60_000),
      body: "Open Workspace settings, select Members, then choose Invite teammate. Let us know if the invitation doesn’t arrive." })
      .where(and(eq(ticketMessages.ticketId, openId), eq(ticketMessages.direction, "outbound")));
    await db.insert(ticketApprovals).values({
      ticketId: reviewId, graphThreadId: "ui:" + reviewId, kind: "send_email", confidence: "0.93",
      proposal: { kind: "answer", reason: "Check the browser audio permissions.",
        body: "Thanks for reaching out. Please check that your browser can play sound and that the role play tab is unmuted. If the sound still does not work, send us your browser and device details." },
    });
    await signIn(page, adminEmail);

    for (const viewport of uiViewports) {
      await page.setViewportSize(viewport);
      for (const theme of uiThemes) {
        await page.context().addCookies([{ name: "theme", value: theme, url: baseURL! }]);
        await capturePage(page, "/dashboard/tickets?queue=all", "tickets", viewport, theme, "All tickets");
        const phone = viewport.width === 390;
        const rows = page.getByTestId("ticket-row").filter({ visible: true });
        expect(await rows.count()).toBeGreaterThanOrEqual(2);
        for (const row of await rows.all()) {
          await expect(row.getByTestId("ticket-status")).toBeVisible();
          await expect(row.getByTestId("ticket-mailbox")).toBeVisible();
        }
        await db.update(mailboxConnections).set({ status: "active", sendMode: "draft" }).where(eq(mailboxConnections.id,
          db.select({ id: tickets.mailboxConnectionId }).from(tickets).where(eq(tickets.id, reviewId))));
        await capturePage(page, "/dashboard/tickets/" + reviewId, "ticket-review", viewport, theme, "Can't hear the avatar in my role play");
        await expect(page.getByTestId("approval-panel")).toBeVisible();
        if (phone) {
          await expect(page.getByRole("navigation", { name: "Dashboard tabs" })).toHaveCount(0);
          const readReply = page.getByRole("button", { name: "Read the reply" });
          await waitForInteractive(readReply);
          await readReply.click();
          const replySheet = page.getByRole("dialog", { name: "Your reply" });
          await expect(replySheet).toHaveAttribute("data-side", "bottom");
          await expect(replySheet.getByRole("textbox", { name: "Reply" })).toBeInViewport();
          const toolbar = replySheet.getByRole("toolbar", { name: "Reply formatting" });
          await expect(toolbar.getByRole("button", { name: "Bold" })).toBeVisible();
          expect(await toolbar.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
          await expect(replySheet.getByRole("button", { name: "Approve and save draft" })).toBeEnabled();
          await page.keyboard.press("Escape");
          await expect(replySheet).toBeHidden();
        } else {
          await page.setViewportSize({ width: viewport.width, height: 720 });
          const approve = page.getByRole("button", { name: "Approve and save draft" });
          await expect(approve).toBeEnabled();
          await expect(approve).toBeInViewport();
          await page.setViewportSize(viewport);
        }
        if (phone) {
          await page.getByRole("button", { name: "Details" }).click();
          const details = page.getByRole("dialog", { name: "Ticket details" });
          await expect(details).toHaveAttribute("data-side", "bottom");
          await expect(details.getByRole("heading", { name: "Properties" })).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(details).toBeHidden();
        }
        await capturePage(page, "/dashboard/tickets/" + openId, "ticket-open", viewport, theme, "How do I invite a teammate to my workspace?");
        await expect(page.getByTestId("approval-panel")).toHaveCount(0);
        await expect(page.getByRole("textbox", { name: "Manual reply" })).toBeInViewport();
        if (phone) {
          await expect(page.getByRole("navigation", { name: "Dashboard tabs" })).toHaveCount(0);
          const toolbar = page.getByRole("toolbar", { name: "Reply formatting" });
          const bold = await toolbar.getByRole("button", { name: "Bold" }).boundingBox();
          expect(bold?.width).toBeGreaterThanOrEqual(44);
          expect(bold?.height).toBeGreaterThanOrEqual(44);
          const backToInbox = page.getByRole("link", { name: "Back to inbox" });
          await waitForInteractive(backToInbox);
          await backToInbox.click();
          await expect(page.getByRole("navigation", { name: "Dashboard tabs" })).toBeVisible();
        }
        for (const [path, name, heading] of [
          ["knowledge-base", "knowledge-base", "Knowledge base"],
          ["settings/users", "users", "Users"],
          ["settings/agents", "agents", "Agents"],
          ["settings/ai-provider", "model-provider", "Model provider"],
          ["analytics", "analytics", "Analytics"],
          ["setup", "setup", "Setup"],
          ["settings/account", "account", "My account"],
        ]) {
          await capturePage(page, "/dashboard/" + path, name, viewport, theme, heading);
        }
      }
    }
  } finally {
    if (articleId) await db.delete(kbEntries).where(eq(kbEntries.id, articleId));
    await db.delete(ticketApprovals).where(eq(ticketApprovals.ticketId, reviewId));
    await teardown();
  }
});

test("the bold shortcut formats the reply without toggling the sidebar", async ({ page }) => {
  const { ticketIds: [ticketId], teardown } = await seedTickets([{ subject: "Formatted reply", withMessages: true }]);
  try {
    await signIn(page, adminEmail);
    await page.goto(`/dashboard/tickets/${ticketId}`);
    const reply = page.getByRole("textbox", { name: "Manual reply" });
    await reply.click();
    await page.keyboard.press("Control+b");
    await page.keyboard.type("Important");
    await expect(reply.locator("strong")).toHaveText("Important");
    await expect(page.getByRole("button", { name: "Bold", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-slot="sidebar"][data-state]').first()).toHaveAttribute("data-state", "expanded");
  } finally {
    await teardown();
  }
});

for (const phone of [false, true]) {
  test(`improve writing keeps formatting and undo on ${phone ? "phone" : "desktop"} without sending`, async ({ page }) => {
    const { ticketIds: [ticketId], teardown } = await seedTickets([{ subject: "Improve a formatted reply", withMessages: true }]);
    try {
      await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await signIn(page, adminEmail);
      const actions: string[] = [];
      await page.route(`**/api/tickets/${ticketId}/reply`, async (route) => {
        if (route.request().method() === "GET") return route.continue();
        const { action, document } = route.request().postDataJSON();
        actions.push(action);
        if (action !== "improve") {
          await route.abort();
          return;
        }
        const run = document.content[0].content[0];
        expect(run).toMatchObject({ text: "Plese open settings.", marks: [{ type: "bold" }] });
        run.text = "Please open settings.";
        await route.fulfill({ json: { document, changed: true } });
      });
      await page.goto(`/dashboard/tickets/${ticketId}`);
      const reply = page.getByRole("textbox", { name: "Manual reply" });
      const improve = page.getByRole("button", { name: "Improve writing" });
      await expect(improve).toBeInViewport();
      await expect(improve).toBeDisabled();
      await reply.click();
      await page.keyboard.press("Control+b");
      await page.keyboard.type("Plese open settings.");
      await expect(reply.locator("strong")).toHaveText("Plese open settings.");
      await improve.click();
      await expect(page.getByText("Writing improved.")).toBeVisible();
      await expect(reply.locator("strong")).toHaveText("Please open settings.");
      await page.getByRole("button", { name: "Show changes" }).click();
      await expect(page.locator("del")).toContainText("Plese");
      await expect(page.locator("ins")).toContainText("Please");
      await reply.click();
      await page.keyboard.press("Control+z");
      await expect(reply.locator("strong")).toHaveText("Plese open settings.");
      await expect(page.getByText("Writing improved.")).toHaveCount(0);
      expect(actions).toEqual(["improve"]);
    } finally {
      await teardown();
    }
  });
}

for (const phone of [false, true]) {
  test(`approval updates the ${phone ? "phone" : "desktop"} ticket without a manual refresh`, async ({ page }) => {
    test.setTimeout(60_000);
    const subject = phone ? "Phone approval update" : "Desktop approval update";
    const { ticketIds: [ticketId], teardown } = await seedTickets([{ subject, withMessages: true }]);
    try {
      await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      const adminId = await userIdFor(adminEmail);
      const [ticket] = await db.update(tickets).set({ status: "pending_review" })
        .where(eq(tickets.id, ticketId)).returning();
      await db.update(mailboxConnections).set({ status: "active", sendMode: "draft" })
        .where(eq(mailboxConnections.id, ticket.mailboxConnectionId));
      await db.update(ticketMessages).set({
        recipients: { from: { address: "customer@example.com" }, replyTo: [], to: [{ address: "customer@example.com" }], cc: [] },
      }).where(eq(ticketMessages.ticketId, ticketId));
      const [inbound] = await db.select({ id: ticketMessages.id }).from(ticketMessages)
        .where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.direction, "inbound")));
      const [run] = await db.insert(workflowRuns).values({
        ticketId, inboundMessageId: inbound.id, status: "waiting_review",
        trigger: "manual", startedAt: new Date(),
      }).returning({ id: workflowRuns.id });
      const [approval] = await db.insert(ticketApprovals).values({
        ticketId, graphThreadId: `ticket:${ticketId}:inbound:${inbound.id}`,
        kind: "send_email", confidence: "0.95", proposal: { body: "Your password can be reset." },
      }).returning({ id: ticketApprovals.id });

      // Control when the worker starts and finishes so both UI states can be observed.
      await page.route(`**/api/tickets/${ticketId}/approvals/${approval.id}`, async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          decision: "approve", recipients: { to: [{ address: "customer@example.com" }], cc: [] },
        });
        await db.transaction(async (tx) => {
          await tx.update(ticketApprovals).set({
            status: "decided", decision: "approve", decidedAt: new Date(), decidedByUserId: adminId,
          }).where(eq(ticketApprovals.id, approval.id));
          await tx.update(workflowRuns).set({ status: "running", jobId: approval.id }).where(eq(workflowRuns.id, run.id));
        });
        await route.fulfill({ json: { ok: true } });
      });

      await signIn(page, adminEmail);
      await page.goto(`/dashboard/tickets/${ticketId}`);
      const sheet = page.getByRole("dialog", { name: "Your reply" });
      if (phone) {
        const open = page.getByRole("button", { name: "Read the reply" });
        await waitForInteractive(open);
        await open.click();
        await expect(sheet).toBeVisible();
      }
      const approve = (phone ? sheet : page).getByRole("button", { name: "Approve and save draft" });
      await waitForInteractive(approve);
      // The background worker cannot reach this fake mailbox and may already have marked it as failing.
      await expect(async () => {
        await db.update(mailboxConnections).set({ status: "active" })
          .where(eq(mailboxConnections.id, ticket.mailboxConnectionId));
        if (await approve.isDisabled()) {
          await page.reload();
          if (phone) await page.getByRole("button", { name: "Read the reply" }).click();
        }
        await approve.click({ timeout: 2_000 });
      }).toPass();
      if (phone) await expect(sheet).toBeHidden();
      await expect(page.getByRole("heading", { name: "Working on this email" })).toBeVisible();
      await expect(page.getByTestId("approval-panel")).toHaveCount(0, { timeout: 20_000 });

      await db.transaction(async (tx) => {
        await tx.insert(ticketMessages).values({
          ticketId, direction: "outbound", delivery: "drafted", approvalId: approval.id,
          senderEmail: "support@example.com", body: "Your password can be reset.",
          providerMessageId: crypto.randomUUID(),
        });
        await tx.update(ticketApprovals).set({ status: "superseded" }).where(eq(ticketApprovals.id, approval.id));
        await tx.update(workflowRuns).set({ status: "completed", finishedAt: new Date() }).where(eq(workflowRuns.id, run.id));
      });

      await expect(page.getByRole("heading", { name: "Working on this email" })).toBeHidden({ timeout: 20_000 });
      await expect(page.getByText("Draft saved in Outlook.", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Open in Outlook" })).toBeVisible();
    } finally {
      await teardown();
    }
  });
}

test("a ticket updates after a direct database change", async ({ page }) => {
  test.setTimeout(60_000);
  const { ticketIds: [ticketId], teardown } = await seedTickets([{ subject: "Original ticket subject" }]);
  try {
    await signIn(page, adminEmail);
    await page.goto(`/dashboard/tickets/${ticketId}`);
    await expect(page.getByRole("heading", { name: "Original ticket subject" })).toBeVisible();
    await db.update(tickets).set({ subject: "Changed ticket subject" }).where(eq(tickets.id, ticketId));
    await expect(page.getByRole("heading", { name: "Changed ticket subject" })).toBeVisible({ timeout: 25_000 });
  } finally {
    await teardown();
  }
});

test("new activity preserves an unsent reply", async ({ page }) => {
  test.setTimeout(60_000);
  const { ticketIds: [ticketId], teardown } = await seedTickets([{ subject: "Ticket with an unsent reply", withMessages: true }]);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, adminEmail);
    await page.goto(`/dashboard/tickets/${ticketId}`);
    const reply = page.getByRole("textbox", { name: "Manual reply" });
    await waitForInteractive(page.getByRole("toolbar", { name: "Reply formatting" }).getByRole("button", { name: "Bold" }));
    await reply.fill("This reply is still being written.");
    await db.update(tickets).set({ subject: "An update while writing" }).where(eq(tickets.id, ticketId));
    const newActivity = page.getByRole("region", { name: "Email", exact: true }).getByRole("button", { name: "New activity" });
    await expect(newActivity).toBeVisible({ timeout: 25_000 });
    await expect(page.getByRole("heading", { name: "Ticket with an unsent reply" })).toBeVisible();
    await expect(reply).toHaveText("This reply is still being written.");
    await newActivity.click();
    await expect(page.getByRole("heading", { name: "An update while writing" })).toBeVisible();
    await expect(reply).toHaveText("This reply is still being written.");
  } finally {
    await teardown();
  }
});

for (const [device, viewport] of Object.entries({
  laptop: { width: 1280, height: 720 },
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
})) {
  for (const mode of ["manual", "proposed"] as const) {
    test(`shows and submits ${mode} recipients and opens ticket numbers on ${device}`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize(viewport);
      const assignee = await userIdFor(adminEmail);
      const { ticketIds: [id], teardown } = await seedTickets([{
        subject: "Recipient review request", assignTo: assignee, withMessages: true,
        mailboxAddress: crypto.randomUUID() + "@support.test",
      }]);
      try {
        const [ticket] = await db.select().from(tickets).where(eq(tickets.id, id));
        await db.update(mailboxConnections).set({ status: "active", sendMode: "send" })
          .where(eq(mailboxConnections.id, ticket.mailboxConnectionId));
        const cc = [{ address: "colleague@support.test" }, { address: "billing@support.test" }, { address: "team@support.test" }];
        await db.update(ticketMessages).set({
          recipients: { from: { address: "customer@example.com" }, replyTo: [],
            to: [{ address: "customer@example.com" }], cc },
        }).where(eq(ticketMessages.ticketId, id));
        await db.update(ticketMessages).set({ senderName: "Customer Name" })
          .where(and(eq(ticketMessages.ticketId, id), eq(ticketMessages.direction, "inbound")));

        let endpoint = "/api/tickets/" + id + "/reply";
        if (mode === "proposed") {
          const [approval] = await db.insert(ticketApprovals).values({
            ticketId: id, graphThreadId: "test:" + id, kind: "send_email",
            proposal: { body: "Here is the fix." }, confidence: "1",
          }).returning();
          await db.update(tickets).set({ status: "pending_review" }).where(eq(tickets.id, id));
          endpoint = "/api/tickets/" + id + "/approvals/" + approval.id;
        }
        await page.route("**" + endpoint, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          await route.fulfill({ json: { ok: true, delivery: "sent" } });
        });
        await page.route(`**/api/tickets/${id}/reply`, async (route) => {
          if (route.request().method() !== "POST" || route.request().postDataJSON().action !== "improve") return route.fallback();
          await route.fulfill({ json: { document: replyDocumentFromText("The settings should now work."), changed: true } });
        });
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "clipboard", { value: {
            async writeText(value: string) { document.documentElement.dataset.copied = value; },
          } });
        });

        const reference = "IMD-" + ticket.number;
        await page.goto("/t/" + reference);
        await expect(page).toHaveURL(/\/login\?ticket=/);
        await waitForInteractive(page.getByLabel("Email"));
        await page.getByLabel("Email").fill(adminEmail);
        await page.getByLabel("Password").fill(password);
        await page.getByRole("button", { name: "Sign in" }).click();
        await expect(page).toHaveURL(new RegExp("/dashboard/tickets/" + id + "$"));
        await expect(page).toHaveTitle(new RegExp(reference));

        const referenceBadge = page.getByRole("button", { name: "Copy " + reference + " with subject and link" });
        if (device === "phone") {
          const subject = page.getByRole("heading", { name: ticket.subject });
          expect((await referenceBadge.boundingBox())?.x).toBe((await subject.boundingBox())?.x);
        }
        await referenceBadge.click();
        const link = new URL("/t/" + reference, page.url()).href;
        await expect(page.locator("html")).toHaveAttribute("data-copied", reference + " " + ticket.subject + " " + link);
        await page.getByRole("button", { name: "Ticket actions", exact: true }).click();
        await page.getByRole("menuitem", { name: "Copy ticket number" }).click();
        await expect(page.locator("html")).toHaveAttribute("data-copied", reference);
        await page.goto("/t/" + ticket.number);
        await expect(page).toHaveURL(new RegExp("/dashboard/tickets/" + id + "$"));

        const manual = mode === "manual";
        const phone = device === "phone";
        const dock = manual ? page.getByRole("region", { name: "Reply to customer" })
          : phone ? page.getByRole("dialog", { name: "Your reply" }) : page.getByTestId("approval-panel");
        const fields = dock.getByRole("group", { name: "Reply recipients" });
        const reply = dock.getByRole("textbox", { name: manual ? "Manual reply" : "Reply" });
        const warning = dock.getByRole("alert").filter({ hasText: "Customer Name won't receive this reply." });
        async function openDock() {
          if (!manual && phone) await page.getByRole("button", { name: "Read the reply" }).click();
          await expect(fields.getByRole("button", { name: "Edit" })).toBeEnabled();
        }
        async function expectActionsInViewport(edited = false) {
          const actions = manual ? ["Draft with agent", "Send"] : [edited ? "Send edited reply" : "Approve and send", "Ask for changes", "Take over"];
          for (const name of actions) await expect(dock.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
          if (manual && phone) {
            expect((await dock.boundingBox())!.height).toBeLessThanOrEqual(viewport.height * 0.6);
            const firstMessage = page.getByRole("region", { name: "Conversation" }).getByRole("article").first();
            await expect(firstMessage.getByText("Customer Name", { exact: true })).toBeInViewport({ ratio: 1 });
          }
        }
        async function replaceCustomer() {
          await fields.getByRole("button", { name: "Remove customer@example.com from To" }).click();
          await expect(fields.getByRole("button", { name: "Done" })).toBeDisabled();
          await expect(warning).toBeInViewport({ ratio: 1 });
          await fields.getByRole("textbox", { name: "Add To address" }).fill("replacement@example.com");
          await fields.getByRole("button", { name: "Add to To" }).click();
        }

        await openDock();
        await expect(fields.getByRole("button", { name: "Customer Name (Customer)" })).toBeVisible();
        await expect(fields.getByRole("button", { name: "colleague@support.test (Colleague)" })).toBeVisible();
        await expect(fields.getByText(/^\+[12] more Cc recipients$/).filter({ visible: true })).toBeVisible();
        await expect(fields.getByRole("textbox", { name: "Add To address" })).toHaveCount(0);
        await expect(warning).toHaveCount(0);
        await expectActionsInViewport();
        await fields.getByRole("button", { name: "Edit" }).click();
        await expectActionsInViewport();
        await fields.getByRole("button", { name: "Done" }).click();

        if (manual) await reply.fill("Here is the fix.");
        await dock.getByRole("button", { name: "Improve writing" }).click();
        await dock.getByRole("button", { name: "Show changes" }).click();
        await expect(dock.getByRole("region", { name: "Writing changes" })).toBeVisible();
        await expectActionsInViewport(true);

        await fields.getByRole("button", { name: "Edit" }).click();
        await expect(fields.getByRole("textbox", { name: "Add Cc address" })).toBeVisible();
        await expectActionsInViewport(true);
        await replaceCustomer();
        await expectActionsInViewport(true);
        await fields.getByRole("button", { name: "Done" }).click();
        await expect(warning).toBeInViewport({ ratio: 1 });
        await expect(dock.getByRole("region", { name: "Writing changes" })).toBeVisible();
        await expectActionsInViewport(true);
        await dock.getByRole("button", { name: "Undo" }).filter({ hasText: "Undo" }).click();
        await expectActionsInViewport();
        await fields.getByRole("button", { name: "Edit" }).click();
        await expect(warning).toBeInViewport({ ratio: 1 });
        await expectActionsInViewport();
        await fields.getByRole("button", { name: "Done" }).click();

        const send = dock.getByRole("button", { name: manual ? "Send" : "Approve and send", exact: true });
        const submitted = page.waitForRequest((request) =>
          request.method() === "POST" && request.url().endsWith(endpoint) && request.postDataJSON().action !== "improve");
        // The background worker may mark the fake mailbox as failing before submission.
        await expect(async () => {
          await db.update(mailboxConnections).set({ status: "active" }).where(eq(mailboxConnections.id, ticket.mailboxConnectionId));
          if (await dock.getByText("The mailbox that received this ticket is disconnected.", { exact: true }).isVisible()) {
            await page.reload();
            await openDock();
            await fields.getByRole("button", { name: "Edit" }).click();
            await replaceCustomer();
            if (manual) await reply.fill("Here is the fix.");
          }
          await send.click({ timeout: 2_000 });
        }).toPass();
        expect((await submitted).postDataJSON()).toMatchObject({
          ...(mode === "proposed" && { decision: "approve" }),
          recipients: { to: [{ address: "replacement@example.com" }], cc },
        });
      } finally {
        await teardown();
      }
    });
  }
}

for (const phone of [false, true]) {
  test.describe(`sent recipient badges on ${phone ? "phone" : "desktop"}`, () => {
    test.use({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone });

    test("shows recipients on a collapsed reply and flags a sent reply that omits the customer", async ({ page }) => {
      const agentId = await userIdFor(agentEmail);
      const mailboxAddress = "support@badge-check.test";
      const subject = "Follow-up about account access";
      const { ticketIds: [ticketId], teardown } = await seedTickets([{ subject, assignTo: agentId, mailboxAddress }]);
      try {
        const base = {
          ticketId, direction: "outbound", delivery: "sent", senderEmail: mailboxAddress,
          sentVia: "support_hub",
        } as const;
        const colleague = { address: "billing@badge-check.test", name: "Billing" };
        const details = { from: { address: mailboxAddress }, replyTo: [], cc: [colleague] };
        await db.insert(ticketMessages).values([
          { ...base, body: "We are looking into it.", providerMessageId: crypto.randomUUID(), sentAt: new Date(1),
            recipients: { ...details, to: [{ address: "customer@example.com", name: "Customer Name" }] } },
          { ...base, body: "Can you look into this?", providerMessageId: crypto.randomUUID(), sentAt: new Date(2),
            recipients: { ...details, to: [{ address: "partner@example.org", name: "Partner" }] } },
        ]);

        await signIn(page, agentEmail);
        await page.goto("/dashboard/tickets");
        const row = page.getByTestId("ticket-row").filter({ has: page.getByRole("link", { name: subject }) });
        await expect(row.getByText("Customer not included")).toBeVisible();
        const link = row.getByRole("link", { name: subject });
        await waitForInteractive(link);
        await link.click();

        const conversation = page.getByRole("region", { name: "Conversation" });
        const [first, latest] = [conversation.getByRole("article").first(), conversation.getByRole("article").last()];
        await expect(first.getByRole("button", { name: /support@badge-check\.test.*Support/ })).toHaveAttribute("aria-expanded", "false");
        const customer = first.getByRole("button", { name: "Customer Name (Customer)" });
        await expect(customer).toBeVisible();
        await expect(first.getByRole("button", { name: "Billing (Colleague)" })).toBeVisible();
        await expect(latest.getByRole("button", { name: "Partner (External)" })).toBeVisible();
        await expect(latest.getByText("Customer not included")).toBeVisible();

        if (phone) await customer.tap();
        else await customer.hover();
        await expect(page.getByRole("tooltip").getByText("customer@example.com")).toBeVisible();
      } finally {
        await teardown();
      }
    });
  });
}
