import { test, expect } from "@playwright/test";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { attachments, mailboxConnections, ticketMessages, tickets } from "@/lib/db/schema";
import { seedCredentialAccount } from "./helpers/credential-account";
import { waitForInteractive } from "./helpers/ui";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQCbj0HwAD6AI2poRTfwAAAABJRU5ErkJggg==", "base64");

test("shows email pictures inside the sandbox and lets the reader retry and open them", async ({ page }) => {
  const email = "e2e-inline-pictures@example.test";
  const password = "correct-horse-battery-staple";
  const agent = await seedCredentialAccount({ email, name: "Picture reader", password });
  const [mailbox] = await db.insert(mailboxConnections).values({
    provider: "microsoft", authMode: "application", mailboxAddress: "pictures@example.test",
    status: "disconnected", connectedByUserId: agent.id,
  }).returning({ id: mailboxConnections.id });
  const [ticket] = await db.insert(tickets).values({
    subject: "Pictures in email", requesterEmail: "sender@example.test", providerThreadId: crypto.randomUUID(),
    mailboxConnectionId: mailbox.id, assignedToUserId: agent.id,
  }).returning({ id: tickets.id });

  try {
    const [message] = await db.insert(ticketMessages).values({
      ticketId: ticket.id, direction: "inbound", senderEmail: "sender@example.test",
      body: "Here are the pictures.", providerMessageId: crypto.randomUUID(),
      bodyHtml: '<p>Here are the pictures.</p><a href="https://example.test/help">Help with these pictures</a>' +
        '<p><img width="160" height="160" src="cid:%3COne%40test%3E" alt="First picture"></p>' +
        '<p><img width="160" height="80" src="cid:missing" alt="Second picture"></p>' +
        '<blockquote><img width="80" height="80" src="cid:quoted" alt="Quoted picture"></blockquote>',
    }).returning({ id: ticketMessages.id });
    const [first, second] = await db.insert(attachments).values(["one", "missing"].map((id) => ({
      ticketMessageId: message.id, providerAttachmentId: id, filename: "image.png",
      contentType: "image/png", sizeBytes: png.length,
    }))).returning({ id: attachments.id });
    const hits: string[] = [];
    await page.route(`**/api/messages/${message.id}/inline-picture?*`, async (route) => {
      const cid = new URL(route.request().url()).searchParams.get("cid")!;
      hits.push(cid);
      if (cid === "missing") {
        return route.fulfill({ status: 404, json: { error: "Picture not found in the mailbox." } });
      }
      return route.fulfill({ body: png, contentType: "image/png",
        headers: { "X-Picture-Attachment-Ids": cid === "one@test" ? first.id : "" } });
    });
    await page.route(`**/api/attachments/${second.id}`, (route) =>
      route.fulfill({ status: 503, json: { error: "The attachment's mailbox is disconnected." } }));

    await page.goto("/login");
    const signIn = page.getByLabel("Email");
    await waitForInteractive(signIn);
    await signIn.fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/dashboard(?:\/setup)?$/);
    await page.goto(`/dashboard/tickets/${ticket.id}`);

    const iframe = page.getByTitle("Email from sender@example.test", { exact: true });
    const frame = page.frameLocator('iframe[title="Email from sender@example.test"]');
    await expect(iframe).toHaveAttribute("sandbox", "");
    const picture = frame.getByAltText("First picture");
    await expect(picture).toHaveAttribute("src", /^data:image\/png;base64,/);
    await expect(picture).toHaveJSProperty("naturalWidth", 1);
    await expect(frame.getByText("Second picture")).toBeVisible();
    await expect(frame.getByText("Try again")).toBeVisible();
    expect(hits).not.toContain("quoted");
    await expect(page.getByRole("link", { name: "Help with these pictures" })).toHaveAttribute("href", "https://example.test/help");
    await expect(page.locator(`a[href="/api/attachments/${first.id}"]`)).toHaveCount(0);
    await expect(page.locator(`a[href="/api/attachments/${second.id}"]`)).toContainText("image.png");

    const openPicture = page.getByRole("button", { name: "Open First picture full size" });
    await openPicture.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "First picture" });
    await expect(dialog.getByRole("link", { name: "Download picture" })).toHaveAttribute("download", "");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(openPicture).toBeFocused();

    await page.getByRole("button", { name: "Try again: Second picture" }).click();
    await expect.poll(() => hits.filter((id) => id === "missing").length).toBe(2);
    await page.getByRole("button", { name: "Show quoted text" }).click();
    await expect(page.frameLocator('iframe[title="Quoted email history"]').getByAltText("Quoted picture"))
      .toHaveJSProperty("naturalWidth", 1);
    await expect(page.getByText("The attachment's mailbox is disconnected.")).toBeVisible();

    const messageToggle = page.getByRole("article")
      .getByRole("button", { name: /sender@example\.test/ });
    await messageToggle.click();
    await expect(iframe).toHaveCount(0);
    await messageToggle.click();
    await expect(picture).toHaveJSProperty("naturalWidth", 1);
    expect(hits.filter((id) => id === "one@test")).toHaveLength(1);
  } finally {
    await db.delete(tickets).where(eq(tickets.id, ticket.id));
    await db.delete(mailboxConnections).where(eq(mailboxConnections.id, mailbox.id));
  }
});
