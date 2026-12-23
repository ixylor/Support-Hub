import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { user } from "@/lib/auth/schema";
import { db } from "@/lib/db/client";
import { attachments, mailboxConnections, ticketMessages, tickets } from "@/lib/db/schema";
import type { InlineAttachmentRef } from "@/lib/ingestion/provider";
import { MAX_PICTURE_BYTES } from "@/lib/mail/inline-picture";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), active: vi.fn(), list: vi.fn(), download: vi.fn(), token: vi.fn(),
}));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/mailbox/connection", () => ({ getActiveConnectionForMailbox: mocks.active }));
vi.mock("@/lib/mailbox/access-token", () => ({ getAccessToken: mocks.token }));
vi.mock("@/lib/ingestion/providers", () => ({
  getMailProvider: () => ({ listInlineAttachments: mocks.list, downloadAttachment: mocks.download }),
}));

const png = Buffer.from("89504e470d0a1a0a", "hex");
const mailboxAddress = "inline-route@example.test";
const providerMessageId = "provider-message-id";
const first: InlineAttachmentRef = {
  contentId: "<First@example.test>", id: "provider-first", filename: "image.png", contentType: "image/png", sizeBytes: 128,
};
const second: InlineAttachmentRef = { ...first, contentId: "second", id: "provider-second" };

let agentId: string;
let ticketId: string;
let mailboxId: string;
let storedId: string;
let firstAttachmentId: string;

beforeAll(async () => {
  agentId = crypto.randomUUID();
  await db.insert(user).values({ id: agentId, name: "Picture test agent", email: mailboxAddress, role: "agent" });
  const [connection] = await db.insert(mailboxConnections).values({
    provider: "microsoft", authMode: "application", mailboxAddress, connectedByUserId: agentId, status: "disconnected",
  }).returning({ id: mailboxConnections.id });
  mailboxId = connection.id;
  const [ticket] = await db.insert(tickets).values({
    subject: "Pictures", requesterEmail: "customer@example.test", providerThreadId: crypto.randomUUID(),
    assignedToUserId: agentId, mailboxConnectionId: mailboxId,
  }).returning({ id: tickets.id });
  ticketId = ticket.id;
  const [message] = await db.insert(ticketMessages).values({
    ticketId, providerMessageId, direction: "inbound", senderEmail: "customer@example.test", body: "Pictures",
  }).returning({ id: ticketMessages.id });
  storedId = message.id;
  const [row] = await db.insert(attachments).values({
    ticketMessageId: storedId, providerAttachmentId: first.id, filename: first.filename,
    contentType: first.contentType, sizeBytes: 128,
  }).returning({ id: attachments.id });
  firstAttachmentId = row.id;
});

afterAll(async () => {
  await db.delete(tickets).where(eq(tickets.id, ticketId));
  await db.delete(mailboxConnections).where(eq(mailboxConnections.id, mailboxId));
  await db.delete(user).where(eq(user.id, agentId));
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ user: { id: agentId, role: "agent" } });
  mocks.active.mockResolvedValue({ id: crypto.randomUUID(), provider: "microsoft", mailboxAddress });
  mocks.token.mockResolvedValue("mailbox-token");
  mocks.list.mockResolvedValue([first, second]);
  mocks.download.mockResolvedValue(png);
});

function getPicture(cid: string, messageId = storedId) {
  const query = new URLSearchParams({ cid, providerMessageId: "ignored", mailboxAddress: "ignored" });
  const request = new Request(`http://localhost/api/messages/${messageId}/inline-picture?${query}`);
  return GET(request, { params: Promise.resolve({ messageId }) });
}

describe("inline picture route", () => {
  it("serves the assigned agent, coalesces the list and returns only local attachment IDs", async () => {
    const [result, other] = await Promise.all([getPicture("%3CFIRST%40EXAMPLE.TEST%3E"), getPicture("second")]);
    expect(result.status).toBe(200);
    expect(other.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledExactlyOnceWith("mailbox-token", providerMessageId, mailboxAddress);
    expect(mocks.download.mock.calls.map(([, , attachment]) => attachment.id).sort()).toEqual([first.id, second.id]);
    expect(result.headers.get("Content-Type")).toBe("image/png");
    expect(result.headers.get("Cache-Control")).toBe("private, max-age=3600");
    expect(result.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(result.headers.get("X-Picture-Attachment-Ids")).toBe(firstAttachmentId);
    expect(other.headers.get("X-Picture-Attachment-Ids")).toBe("");
    expect(Buffer.from(await result.arrayBuffer())).toEqual(png);
  });

  it("serves an administrator without an assignment", async () => {
    mocks.session.mockResolvedValue({ user: { id: "admin", role: "admin" } });
    expect((await getPicture("first@example.test")).status).toBe(200);
  });

  it("hides the message from an unassigned agent", async () => {
    mocks.session.mockResolvedValue({ user: { id: "someone-else", role: "agent" } });
    expect((await getPicture("first@example.test")).status).toBe(404);
    expect(mocks.active).not.toHaveBeenCalled();
  });

  it("requires a session before looking up the mailbox", async () => {
    mocks.session.mockResolvedValue(null);
    expect((await getPicture("first@example.test")).status).toBe(401);
    expect(mocks.active).not.toHaveBeenCalled();
  });

  it("returns 404 for unknown message and content IDs", async () => {
    expect((await getPicture("first@example.test", crypto.randomUUID())).status).toBe(404);
    expect((await getPicture("missing")).status).toBe(404);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it("limits the downloaded bytes rather than trusting the reported size", async () => {
    mocks.list.mockResolvedValue([first, { ...second, sizeBytes: 1 }]);
    expect((await getPicture("second")).status).toBe(200);
    expect(mocks.download.mock.calls[0].at(-1)).toMatchObject({ maxBytes: MAX_PICTURE_BYTES });
    mocks.download.mockResolvedValue(Buffer.alloc(MAX_PICTURE_BYTES + 1));
    expect((await getPicture("second")).status).toBe(413);
  });

  it("rejects declared SVG and SVG bytes mislabeled as PNG", async () => {
    mocks.list.mockResolvedValue([first, { ...second, contentType: "image/svg+xml" }]);
    expect((await getPicture("second")).status).toBe(415);
    expect(mocks.download).not.toHaveBeenCalled();
    mocks.download.mockResolvedValue(Buffer.from("<svg></svg>"));
    expect((await getPicture("first@example.test")).status).toBe(415);
  });

  it("reports a disconnected mailbox", async () => {
    mocks.active.mockResolvedValue(null);
    const response = await getPicture("first@example.test");
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: expect.stringContaining("disconnected") });
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
