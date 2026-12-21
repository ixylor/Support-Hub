import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { attachments, mailboxConnections, ticketMessages, tickets } from "@/lib/db/schema";
import { user } from "@/lib/auth/schema";
import { getAccessToken } from "@/lib/mailbox/access-token";
import { MailboxCredentialsError } from "@/lib/mailbox/errors";

const TEST_DIR = "./storage/attachments-route-test";

vi.mock("@/lib/auth/server", () => ({
  auth: { api: { getSession: vi.fn() } },
}));
vi.mock("@/lib/mailbox/access-token", () => ({ getAccessToken: vi.fn() }));

function params(attachmentId: string) {
  return { params: Promise.resolve({ attachmentId }) };
}

describe("GET /api/attachments/[attachmentId]", () => {
  let userId: string;
  let adminId: string;
  let agentId: string;
  let strangerId: string;
  let connectionId: string;
  let ticketId: string;
  let messageId: string;

  beforeAll(async () => {
    const [seedUser] = await db
      .insert(user)
      .values({
        id: `attachment-route-test-${crypto.randomUUID()}`,
        name: "Seed",
        email: `attachment-route-test-${crypto.randomUUID()}@example.com`,
      })
      .returning({ id: user.id });
    userId = seedUser.id;

    // The route now answers differently per role, so the suite needs a real
    // admin, the agent the ticket is assigned to, and an agent who is not.
    const [seedAdmin] = await db
      .insert(user)
      .values({
        id: `attachment-route-admin-${crypto.randomUUID()}`,
        name: "Admin",
        email: `attachment-route-admin-${crypto.randomUUID()}@example.com`,
        role: "admin",
      })
      .returning({ id: user.id });
    adminId = seedAdmin.id;

    const [seedAgent] = await db
      .insert(user)
      .values({
        id: `attachment-route-agent-${crypto.randomUUID()}`,
        name: "Assigned Agent",
        email: `attachment-route-agent-${crypto.randomUUID()}@example.com`,
      })
      .returning({ id: user.id });
    agentId = seedAgent.id;

    const [seedStranger] = await db
      .insert(user)
      .values({
        id: `attachment-route-stranger-${crypto.randomUUID()}`,
        name: "Other Agent",
        email: `attachment-route-stranger-${crypto.randomUUID()}@example.com`,
      })
      .returning({ id: user.id });
    strangerId = seedStranger.id;

    const [connection] = await db
      .insert(mailboxConnections)
      .values({
        provider: "microsoft",
        mailboxAddress: "attachments-support@example.com",
        authMode: "application",
        connectedByUserId: seedUser.id,
        status: "active",
      })
      .returning({ id: mailboxConnections.id });
    connectionId = connection.id;

    const [ticket] = await db
      .insert(tickets)
      .values({
        subject: "Attachment route test",
        requesterEmail: "customer@example.com",
        status: "new",
        mailboxConnectionId: connectionId,
        providerThreadId: `thread-${crypto.randomUUID()}`,
        assignedToUserId: seedAgent.id,
      })
      .returning({ id: tickets.id });
    ticketId = ticket.id;

    const [message] = await db
      .insert(ticketMessages)
      .values({
        ticketId,
        direction: "inbound",
        senderEmail: "customer@example.com",
        body: "See attached.",
        providerMessageId: `provider-msg-${crypto.randomUUID()}`,
      })
      .returning({ id: ticketMessages.id });
    messageId = message.id;
  });

  beforeEach(() => {
    vi.stubEnv("ATTACHMENTS_DIR", TEST_DIR);
    vi.mocked(getAccessToken).mockRejectedValue(new MailboxCredentialsError("Missing credentials"));
  });

  afterAll(async () => {
    await db.delete(ticketMessages).where(eq(ticketMessages.id, messageId));
    await db.delete(tickets).where(eq(tickets.id, ticketId));
    await db.delete(mailboxConnections).where(eq(mailboxConnections.id, connectionId));
    await db.delete(user).where(eq(user.id, userId));
    await db.delete(user).where(eq(user.id, adminId));
    await db.delete(user).where(eq(user.id, agentId));
    await db.delete(user).where(eq(user.id, strangerId));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    await db.delete(attachments).where(eq(attachments.ticketMessageId, messageId));
    if (existsSync(TEST_DIR)) {
      await rm(TEST_DIR, { recursive: true, force: true });
    }
  });

  it("rejects an unauthenticated request without serving file bytes", async () => {
    const { auth } = await import("@/lib/auth/server");
    vi.mocked(auth.api.getSession).mockResolvedValue(null);

    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/attachments/x"), params(crypto.randomUUID()));

    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("hello");
  });

  it("returns 404 for an attachment id that does not exist", async () => {
    const { auth } = await import("@/lib/auth/server");
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: adminId, role: "admin" } } as never);

    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/attachments/x"), params(crypto.randomUUID()));

    expect(response.status).toBe(404);
  });

  it("returns 404 for a malformed attachment id instead of erroring", async () => {
    const { auth } = await import("@/lib/auth/server");
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: adminId, role: "admin" } } as never);

    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/attachments/x"), params("not-a-uuid"));

    expect(response.status).toBe(404);
  });

  it("fetches an inline-safe image from the mailbox on demand", async () => {
    const { auth } = await import("@/lib/auth/server");
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: adminId, role: "admin" } } as never);

    vi.mocked(getAccessToken).mockResolvedValue("test-app-token");
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      contentBytes: Buffer.from("fake-png-bytes").toString("base64"),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const [attachment] = await db
      .insert(attachments)
      .values({
        ticketMessageId: messageId,
        filename: "photo.png",
        providerAttachmentId: "provider-attachment-id",
        contentType: "image/png",
        sizeBytes: 14,
      })
      .returning({ id: attachments.id });

    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/attachments/x"), params(attachment.id));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toMatch(/^inline/);
    expect(await response.text()).toBe("fake-png-bytes");
    expect(getAccessToken).toHaveBeenCalledWith(expect.objectContaining({ id: connectionId, authMode: "application" }));
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/graph\.microsoft\.com\/v1\.0\/users\/attachments-support%40example\.com\/messages\/.*\/attachments\/provider-attachment-id$/),
      expect.anything()
    );
  });

  it("reports when mailbox credentials are unavailable for an HTML attachment", async () => {
    const { auth } = await import("@/lib/auth/server");
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: adminId, role: "admin" } } as never);

    const dir = resolve(TEST_DIR, messageId);
    await mkdir(dir, { recursive: true });
    const filePath = resolve(dir, "page.html");
    await writeFile(filePath, Buffer.from("<script>alert(1)</script>"));

    const [attachment] = await db
      .insert(attachments)
      .values({
        ticketMessageId: messageId,
        filename: "page.html",
        providerAttachmentId: "provider-attachment-id",
        contentType: "text/html",
        sizeBytes: 26,
      })
      .returning({ id: attachments.id });

    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/attachments/x"), params(attachment.id));

    expect(response.status).toBe(503);
  });

  it("reports when mailbox credentials are unavailable for an SVG attachment", async () => {
    const { auth } = await import("@/lib/auth/server");
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: adminId, role: "admin" } } as never);

    const dir = resolve(TEST_DIR, messageId);
    await mkdir(dir, { recursive: true });
    const filePath = resolve(dir, "image.svg");
    await writeFile(filePath, Buffer.from("<svg onload='alert(1)'></svg>"));

    const [attachment] = await db
      .insert(attachments)
      .values({
        ticketMessageId: messageId,
        filename: "image.svg",
        providerAttachmentId: "provider-attachment-id",
        contentType: "image/svg+xml",
        sizeBytes: 30,
      })
      .returning({ id: attachments.id });

    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/attachments/x"), params(attachment.id));

    expect(response.status).toBe(503);
  });

  it("does not read an old local path when mailbox credentials are unavailable", async () => {
    const { auth } = await import("@/lib/auth/server");
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: adminId, role: "admin" } } as never);

    const outsideDir = resolve("./storage/outside-attachments-test");
    await mkdir(outsideDir, { recursive: true });
    const outsidePath = resolve(outsideDir, "secret.txt");
    await writeFile(outsidePath, Buffer.from("should never be served"));

    const [attachment] = await db
      .insert(attachments)
      .values({
        ticketMessageId: messageId,
        filename: "secret.txt",
        providerAttachmentId: "provider-attachment-id",
        contentType: "text/plain",
        sizeBytes: 23,
      })
      .returning({ id: attachments.id });

    try {
      const { GET } = await import("./route");
      const response = await GET(new Request("http://localhost/api/attachments/x"), params(attachment.id));

      expect(response.status).toBe(503);
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it("reports mailbox credentials are needed to fetch an attachment", async () => {
    const { auth } = await import("@/lib/auth/server");
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: adminId, role: "admin" } } as never);

    const dir = resolve(TEST_DIR, messageId);
    await mkdir(dir, { recursive: true });
    const [attachment] = await db
      .insert(attachments)
      .values({
        ticketMessageId: messageId,
        filename: "gone.txt",
        providerAttachmentId: "provider-attachment-id",
        contentType: "text/plain",
        sizeBytes: 5,
      })
      .returning({ id: attachments.id });

    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/attachments/x"), params(attachment.id));

    expect(response.status).toBe(503);
  });

  describe("ticket visibility", () => {
    async function seedAttachment() {
      const dir = resolve(TEST_DIR, messageId);
      await mkdir(dir, { recursive: true });
      const filePath = resolve(dir, "private.txt");
      await writeFile(filePath, Buffer.from("secret-bytes"));

      const [attachment] = await db
        .insert(attachments)
        .values({
          ticketMessageId: messageId,
          filename: "private.txt",
          providerAttachmentId: "provider-attachment-id",
          contentType: "text/plain",
          sizeBytes: 12,
        })
        .returning({ id: attachments.id });
      return attachment.id;
    }

    it("allows the assigned agent to request a live mailbox fetch", async () => {
      const attachmentId = await seedAttachment();
      const { auth } = await import("@/lib/auth/server");
      vi.mocked(auth.api.getSession).mockResolvedValue({
        user: { id: agentId, role: "agent" },
      } as never);

      const { GET } = await import("./route");
      const response = await GET(new Request("http://localhost/api/attachments/x"), params(attachmentId));

      expect(response.status).toBe(503);
    });

    it("404s for an agent the parent ticket is not assigned to, without leaking bytes", async () => {
      const attachmentId = await seedAttachment();
      const { auth } = await import("@/lib/auth/server");
      vi.mocked(auth.api.getSession).mockResolvedValue({
        user: { id: strangerId, role: "agent" },
      } as never);

      const { GET } = await import("./route");
      const response = await GET(new Request("http://localhost/api/attachments/x"), params(attachmentId));

      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("secret-bytes");
    });

    it("404s for an agent when the parent ticket is unassigned", async () => {
      const attachmentId = await seedAttachment();
      await db.update(tickets).set({ assignedToUserId: null }).where(eq(tickets.id, ticketId));
      const { auth } = await import("@/lib/auth/server");
      vi.mocked(auth.api.getSession).mockResolvedValue({
        user: { id: agentId, role: "agent" },
      } as never);

      const { GET } = await import("./route");
      const response = await GET(new Request("http://localhost/api/attachments/x"), params(attachmentId));

      expect(response.status).toBe(404);

      await db.update(tickets).set({ assignedToUserId: agentId }).where(eq(tickets.id, ticketId));
    });

    it("allows an admin to request a live mailbox fetch", async () => {
      const attachmentId = await seedAttachment();
      const { auth } = await import("@/lib/auth/server");
      vi.mocked(auth.api.getSession).mockResolvedValue({
        user: { id: adminId, role: "admin" },
      } as never);

      const { GET } = await import("./route");
      const response = await GET(new Request("http://localhost/api/attachments/x"), params(attachmentId));

      expect(response.status).toBe(503);
    });
  });
});
