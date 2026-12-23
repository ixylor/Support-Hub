import { and, eq, inArray } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { user } from "@/lib/auth/schema";
import { db } from "@/lib/db/client";
import { mailboxConnections, ticketApprovals, ticketMessages, ticketSendAttempts, tickets, workflowRuns } from "@/lib/db/schema";
import { textToEmailHtml } from "@/lib/mail/text-to-html";
import { replyDocumentToHtml, replyDocumentToText, validateReplyDocument } from "@/lib/mail/reply-document";
import { getMailboxConnection, type MailboxConnection } from "@/lib/mailbox/connection";
import { createTestUser } from "@/lib/test-helpers/users";
import { pollMailboxOnce } from "./poll-mailbox";

vi.mock("@/lib/mailbox/access-token", () => ({ getAccessToken: vi.fn(async () => "test-token") }));

const start = "2026-09-01T10:00:00.000Z";
const sendTime = "2026-09-01T11:00:00.000Z";
const later = "2026-09-01T12:00:00.000Z";
const sentUrl = "https://graph.microsoft.com/v1.0/users/outlook-support%40example.test/mailFolders/sentitems/messages";
const formattedReply = "  Hello,\n\n3. Open settings\n\t- Choose alerts\n4. Save\n\nThanks!";
const replyDocument = validateReplyDocument({
  type: "doc", content: [
    { type: "paragraph", attrs: { indent: 2 }, content: [{ type: "text", text: "  Hello,", marks: [{ type: "bold" }] }] },
    { type: "orderedList", attrs: { start: 3 }, content: [{
      type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Open settings", marks: [{ type: "underline" }] }] }],
    }] },
    { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "Thanks!", marks: [{ type: "italic" }] }] }] },
  ],
})!;
const replyFormats = [
  { name: "text", body: formattedReply, html: textToEmailHtml(formattedReply) },
  { name: "formatted document", body: replyDocumentToText(replyDocument), html: replyDocumentToHtml(replyDocument) },
];

function sent(id: string, conversationId: string, sentDateTime = sendTime) {
  return {
    id, conversationId, sentDateTime, internetMessageId: "<" + id + "@example.test>",
    toRecipients: [{ emailAddress: { address: "customer@example.test" } }],
    subject: "Re: Request", uniqueBody: { contentType: "html", content: "<p>Edited reply</p><p>&nbsp;</p><p>Thanks!</p>" },
    body: { contentType: "text", content: "The full reply and quoted history" },
  };
}

describe("Outlook Sent Items polling", () => {
  let owner: string;
  let support: MailboxConnection;
  let personal: MailboxConnection;
  let thread: typeof tickets.$inferSelect;
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(async () => {
    owner = await createTestUser();
    [support, personal] = await db.insert(mailboxConnections).values(["support", "personal"].map((name) => ({
      provider: "microsoft" as const, mailboxAddress: "outlook-" + name + "@example.test",
      authMode: "application" as const, connectedByUserId: owner, sentSyncCursor: start, syncCursor: start,
    }))).returning();
    [thread] = await db.insert(tickets).values({
      mailboxConnectionId: support.id, providerThreadId: "support-thread", requesterEmail: "customer@example.test",
      subject: "Request", status: "approved",
    }).returning();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    const ids = [support.id, personal.id];
    await db.delete(tickets).where(inArray(tickets.mailboxConnectionId, ids));
    await db.delete(mailboxConnections).where(inArray(mailboxConnections.id, ids));
    await db.delete(user).where(eq(user.id, owner));
  });

  function mockGraph(items: unknown[], draftStatus = 200) {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/mailFolders/inbox/messages")) return Response.json({ value: [] });
      if (url.startsWith(sentUrl)) return Response.json({ value: items });
      if (url.endsWith("?$select=isDraft")) return Response.json({ isDraft: true }, { status: draftStatus });
      throw new Error("Unexpected Graph request " + url);
    });
  }

  function messages() {
    return db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, thread.id));
  }

  async function addDraft(providerMessageId: string, sentVia: "support_hub" | null = "support_hub", approvalId?: string) {
    const [draft] = await db.insert(ticketMessages).values({
      ticketId: thread.id, direction: "outbound", senderEmail: support.mailboxAddress, body: "Original draft",
      delivery: "drafted", providerMessageId, sentVia, sentAt: new Date(start), approvalId,
    }).returning();
    return draft;
  }

  it("records the final body, receipt and question status when an immutable draft is sent", async () => {
    const [approval] = await db.insert(ticketApprovals).values({
      ticketId: thread.id, graphThreadId: "question", kind: "send_email", proposal: { kind: "question" },
      confidence: "1", status: "decided", decision: "approve",
    }).returning();
    const draft = await addDraft("stable/id", "support_hub", approval.id);
    const [attempt] = await db.insert(ticketSendAttempts).values({
      ticketId: thread.id, approvalId: approval.id, providerMessageId: draft.providerMessageId, status: "drafted", delivery: "drafted",
    }).returning();
    mockGraph([sent(draft.providerMessageId, thread.providerThreadId)]);
    expect(await pollMailboxOnce(support)).toMatchObject({ error: null, ingested: 0 });
    expect(await messages()).toMatchObject([{
      id: draft.id, delivery: "sent", sentVia: "outlook", sentAt: new Date(sendTime),
      body: "Edited reply\n\nThanks!", bodyHtml: sent("unused", "unused").uniqueBody.content,
      draftBody: "Original draft", messageIdHeader: "<stable/id@example.test>",
    }]);
    const [receipt] = await db.select().from(ticketSendAttempts).where(eq(ticketSendAttempts.id, attempt.id));
    expect(receipt).toMatchObject({ messageId: draft.id, delivery: "sent", status: "sent", completedAt: new Date(sendTime) });
    const [ticket] = await db.select().from(tickets).where(eq(tickets.id, thread.id));
    expect(ticket.status).toBe("waiting_on_customer");
    expect(await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, thread.id))).toEqual([]);
    const [url, request] = fetchMock.mock.calls[1];
    expect(new URL(String(url)).searchParams.get("$filter")).toBe("sentDateTime gt " + start);
    expect(new Headers(request?.headers).get("prefer")).toBe('outlook.body-content-type="html", IdType="ImmutableId"');
  });

  it.each(replyFormats)("keeps the unedited $name draft text and records its sent HTML", async ({ body, html: originalHtml }) => {
    const draft = await addDraft("unchanged");
    await db.update(ticketMessages).set({ body }).where(eq(ticketMessages.id, draft.id));
    const html = originalHtml.replace(' start="3"', "");
    mockGraph([{ ...sent(draft.providerMessageId, thread.providerThreadId), uniqueBody: { contentType: "html", content: html } }]);
    expect((await pollMailboxOnce(support)).error).toBeNull();
    expect(await messages()).toMatchObject([{ id: draft.id, body, bodyHtml: html, draftBody: null, delivery: "sent" }]);
  });

  it("uses visible text only when the full message is the only available body", async () => {
    mockGraph([{
      ...sent("full-body", thread.providerThreadId), uniqueBody: undefined,
      body: { contentType: "html", content: '<p>New reply</p><div id="divRplyFwdMsg">From: Support</div><p>Earlier reply</p>' },
    }]);
    expect((await pollMailboxOnce(support)).error).toBeNull();
    expect(await messages()).toMatchObject([{ body: "New reply", bodyHtml: null }]);
  });

  it("matches the sole older legacy draft and replaces its provider ID", async () => {
    const draft = await addDraft("legacy/id", null);
    mockGraph([sent("new-id", thread.providerThreadId)]);
    expect((await pollMailboxOnce(support)).error).toBeNull();
    expect(await messages()).toMatchObject([{ id: draft.id, providerMessageId: "new-id", delivery: "sent" }]);
  });

  it("matches a web ticket's immutable draft even when its provider conversation is shared", async () => {
    await db.update(tickets).set({ source: "web", providerThreadId: "web-placeholder" }).where(eq(tickets.id, thread.id));
    const [other] = await db.insert(tickets).values({
      mailboxConnectionId: support.id, providerThreadId: "shared-conversation",
      requesterEmail: "someone@example.test", subject: "Other issue",
    }).returning();
    const draft = await addDraft("web-draft");
    mockGraph([sent(draft.providerMessageId, other.providerThreadId)]);
    expect((await pollMailboxOnce(support)).error).toBeNull();
    expect(await messages()).toMatchObject([{ id: draft.id, delivery: "sent", sentVia: "outlook" }]);
    expect(await db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, other.id))).toEqual([]);
  });

  it("finds a sent draft on the same mailbox after reconnecting", async () => {
    const draft = await addDraft("reconnected-draft");
    await db.update(mailboxConnections).set({ status: "disconnected" }).where(eq(mailboxConnections.id, support.id));
    const [replacement] = await db.insert(mailboxConnections).values({
      provider: "microsoft", mailboxAddress: support.mailboxAddress, authMode: "application",
      connectedByUserId: owner, sentSyncCursor: start, syncCursor: start,
    }).returning();
    try {
      mockGraph([sent(draft.providerMessageId, thread.providerThreadId)]);
      expect((await pollMailboxOnce(replacement)).error).toBeNull();
      expect(await messages()).toMatchObject([{ id: draft.id, delivery: "sent" }]);
    } finally {
      await db.delete(mailboxConnections).where(eq(mailboxConnections.id, replacement.id));
    }
  });

  it("keeps ambiguous legacy drafts and unmatched immutable drafts separate from a new reply", async () => {
    await addDraft("legacy-one", null);
    await addDraft("legacy-two", null);
    await addDraft("immutable");
    mockGraph([sent("external", thread.providerThreadId)]);
    expect((await pollMailboxOnce(support)).error).toBeNull();
    expect((await messages()).filter((message) => message.delivery === "drafted")).toHaveLength(3);
    expect((await messages()).filter((message) => message.delivery === "sent")).toMatchObject([{ providerMessageId: "external" }]);
  });

  it("inserts an Outlook reply once, ignores other conversations and mailboxes, and preserves escalation", async () => {
    await db.update(tickets).set({ status: "escalated" }).where(eq(tickets.id, thread.id));
    const [other] = await db.insert(tickets).values({
      mailboxConnectionId: personal.id, providerThreadId: "personal-thread", requesterEmail: thread.requesterEmail, subject: thread.subject,
    }).returning();
    mockGraph([sent("external", thread.providerThreadId), sent("unrelated", "unrelated-thread"), sent("wrong-mailbox", other.providerThreadId)]);
    expect((await pollMailboxOnce(support)).error).toBeNull();
    expect((await pollMailboxOnce((await getMailboxConnection(support.id))!)).error).toBeNull();
    expect(await messages()).toMatchObject([{
      providerMessageId: "external", delivery: "sent", sentVia: "outlook", senderEmail: support.mailboxAddress,
      workflowRequested: false, bodyHtml: sent("external", thread.providerThreadId).uniqueBody.content,
    }]);
    expect(await db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, other.id))).toEqual([]);
    expect(await db.select().from(workflowRuns).where(inArray(workflowRuns.ticketId, [thread.id, other.id]))).toEqual([]);
    const [current] = await db.select().from(tickets).where(eq(tickets.id, thread.id));
    expect(current.status).toBe("escalated");
  });

  it.each(replyFormats)("matches a direct $name receipt without duplicating it", async ({ name, body, html }) => {
    const [direct] = await db.insert(ticketMessages).values({
      ticketId: thread.id, direction: "outbound", senderEmail: support.mailboxAddress, body,
      delivery: "sent", sentVia: "support_hub", providerMessageId: "graph-sent-local", sentAt: new Date(sendTime),
    }).returning();
    mockGraph([{
      ...sent("actual-graph-id", thread.providerThreadId),
      uniqueBody: name === "text" ? { contentType: "html", content: html } : undefined,
      body: { contentType: "html", content: html + '<div id="divRplyFwdMsg">Earlier email</div>' },
    }]);
    expect((await pollMailboxOnce(support)).error).toBeNull();
    expect(await messages()).toMatchObject([{ id: direct.id, providerMessageId: "actual-graph-id", sentVia: "support_hub" }]);
  });

  it("settles an uncertain send by immutable id when several people received it", async () => {
    const [attempt] = await db.insert(ticketSendAttempts).values({
      ticketId: thread.id, idempotencyKey: crypto.randomUUID(), status: "failed", providerMessageId: "uncertain-id",
    }).returning();
    mockGraph([{
      ...sent("uncertain-id", thread.providerThreadId),
      ccRecipients: [{ emailAddress: { address: "copy@example.test", name: "Copy" } }],
    }]);
    expect((await pollMailboxOnce(support)).error).toBeNull();
    const [message] = await messages();
    expect(message).toMatchObject({
      providerMessageId: "uncertain-id", sentVia: "support_hub",
      recipients: { cc: [{ address: "copy@example.test", name: "Copy" }] },
    });
    const [settled] = await db.select().from(ticketSendAttempts).where(eq(ticketSendAttempts.id, attempt.id));
    expect(settled).toMatchObject({ messageId: message.id, status: "sent", delivery: "sent" });
  });

  it("does not match a legacy placeholder when the sent reply has Cc recipients", async () => {
    const [legacy] = await db.insert(ticketMessages).values({
      ticketId: thread.id, direction: "outbound", senderEmail: support.mailboxAddress, body: "Final answer",
      delivery: "sent", sentVia: "support_hub", providerMessageId: "graph-sent-copy", sentAt: new Date(sendTime),
    }).returning();
    mockGraph([{
      ...sent("real-with-copy", thread.providerThreadId), uniqueBody: { content: legacy.body, contentType: "text" },
      ccRecipients: [{ emailAddress: { address: "copy@example.test" } }],
    }]);
    expect((await pollMailboxOnce(support)).error).toBeNull();
    expect((await messages()).map(({ providerMessageId }) => providerMessageId).sort()).toEqual(["graph-sent-copy", "real-with-copy"]);
  });

  it("checks at most 20 old drafts and marks missing ones discarded without modifying the mailbox", async () => {
    const missing = await addDraft("missing/id");
    for (let index = 0; index < 20; index++) await addDraft("old-" + index);
    const [recent] = await db.insert(ticketMessages).values({
      ticketId: thread.id, direction: "outbound", body: "A recent draft", senderEmail: support.mailboxAddress,
      delivery: "drafted", providerMessageId: "recent",
    }).returning();
    mockGraph([], 404);
    expect((await pollMailboxOnce(support)).error).toBeNull();
    const checks = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("?$select=isDraft"));
    expect(checks).toHaveLength(20);
    expect(new Set(checks.map(([url]) => url)).size).toBe(20);
    expect(checks.every(([, request]) => !request?.method && new Headers(request?.headers).get("prefer") === 'IdType="ImmutableId"')).toBe(true);
    const rows = await messages();
    expect(rows.filter((row) => row.delivery === "discarded")).toHaveLength(20);
    expect(rows.find((row) => row.id === recent.id)?.delivery).toBe("drafted");
    expect(rows.find((row) => row.id === missing.id)?.body).toBe("Original draft");
  });

  it("retains a draft on permission errors", async () => {
    const draft = await addDraft("denied");
    mockGraph([], 403);
    expect((await pollMailboxOnce(support)).error).toContain("draft check failed (403)");
    expect(await messages()).toMatchObject([{ id: draft.id, delivery: "drafted" }]);
  });

  it.each([true, false])("retries a failed item with no loss of same-time and later messages (first failure: %s)", async (firstFailure) => {
    const first = sent("first", thread.providerThreadId);
    const second = sent("second", thread.providerThreadId);
    const third = sent("third", "unrelated", later);
    const malformed = { ...(firstFailure ? first : second), uniqueBody: { content: null } };
    mockGraph([firstFailure ? malformed : first, firstFailure ? second : malformed, third]);
    expect((await pollMailboxOnce(support)).error).toContain(firstFailure ? "first" : "second");
    const checkpoint = (await getMailboxConnection(support.id))!;
    expect(checkpoint.sentSyncCursor).toBe(firstFailure ? start : JSON.stringify({ sentAt: sendTime, processedIds: ["first"] }));
    expect(checkpoint.syncCursor).toBe(start);
    mockGraph([first, second, third]);
    expect((await pollMailboxOnce(checkpoint)).error).toBeNull();
    expect((await messages()).map((row) => row.providerMessageId).sort()).toEqual(["first", "second"]);
    expect((await getMailboxConnection(support.id))?.sentSyncCursor).toBe(JSON.stringify({ sentAt: later, processedIds: ["third"] }));
  });

  it("paginates to 200 and resumes at the same timestamp without skipping item 201", async () => {
    const items = Array.from({ length: 201 }, (_, index) => sent("bulk-" + index, "unrelated"));
    items[200].conversationId = thread.providerThreadId;
    const nextLink = sentUrl + "?$skip=150";
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/mailFolders/inbox/messages")) return Response.json({ value: [] });
      if (url === nextLink) return Response.json({ value: items.slice(150) });
      if (url.startsWith(sentUrl)) return Response.json({ value: items.slice(0, 150), "@odata.nextLink": nextLink });
      throw new Error("Unexpected Graph request " + url);
    });
    expect((await pollMailboxOnce(support)).error).toBeNull();
    expect(await messages()).toEqual([]);
    const checkpoint = (await getMailboxConnection(support.id))!;
    expect(JSON.parse(checkpoint.sentSyncCursor!).processedIds).toHaveLength(200);
    expect((await pollMailboxOnce(checkpoint)).error).toBeNull();
    const [added] = await db.select().from(ticketMessages).where(and(
      eq(ticketMessages.ticketId, thread.id), eq(ticketMessages.providerMessageId, "bulk-200"),
    ));
    expect(added).toMatchObject({ sentVia: "outlook" });
  });
});
