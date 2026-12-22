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

const agentEmail = "e2e-tickets-agent@example.com";
const otherAgentEmail = "e2e-tickets-other-agent@example.com";
const adminEmail = "e2e-tickets-admin@example.com";
const password = "correct-horse-battery-staple";

test.beforeAll(async ({ baseURL }) => {
  // Sign up over HTTP rather than importing lib/auth/server directly — see the
  // note in e2e/prompt-settings.spec.ts.
  for (const email of [agentEmail, otherAgentEmail, adminEmail]) {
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

    await page.getByRole("button", { name: /customer@example.com.*Customer/ }).click();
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
    await db.insert(ticketMessages).values(replies.map((message): typeof ticketMessages.$inferInsert => ({
      ...message, ticketId, direction: "outbound", senderEmail: "support@example.com", providerMessageId: crypto.randomUUID(),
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
    await mailbox.selectOption({ label: "personal@example.com" });
    await expect(page).toHaveURL(/mailbox=/);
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
  const { ticketIds: [ticketId], teardown } = await seedTickets([{ subject: "Queued ticket", withMessages: true }]);
  try {
    const [inbound] = await db.select({ id: ticketMessages.id }).from(ticketMessages)
      .where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.direction, "inbound")));
    await db.insert(workflowRuns).values({ ticketId, inboundMessageId: inbound.id, trigger: "manual" });

    await signIn(page, adminEmail);
    await page.goto(`/dashboard/tickets/${ticketId}`);
    await expect(page.getByRole("status").filter({ hasText: "Workflow queued" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Manual reply" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Draft with agent" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await expect(page.getByText("The workflow is drafting a reply right now; wait for the review or reject it first.").first()).toBeVisible();
    const actions = page.getByRole("button", { name: "Ticket actions" });
    await waitForInteractive(actions);
    await actions.click();
    await expect(page.getByRole("menuitem", { name: /run workflow/i })).toHaveCount(0);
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
    await db.update(mailboxConnections).set({ status: "active", sendMode: "draft" }).where(eq(mailboxConnections.id,
      db.select({ id: tickets.mailboxConnectionId }).from(tickets).where(eq(tickets.id, reviewId))));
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
