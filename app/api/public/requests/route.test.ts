import { createHash, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { mailboxConnections, ticketMessages, tickets, webSubmissions, workflowRuns } from "@/lib/db/schema";
import { getBoss, QUEUES, stopBoss } from "@/lib/jobs/boss";
import { getWebFormMailbox, getWebFormMailboxSetting, setWebFormMailbox } from "@/lib/public-requests/mailbox";
import { createRequestToken } from "@/lib/public-requests/timing";
import { createTestUser } from "@/lib/test-helpers/users";
import { POST } from "./route";

const ip = "203.0.113.15";
const subject = "Public form " + randomUUID();
const input = {
  name: "Customer",
  email: "Customer@example.test",
  organisation: "Example Org",
  subject,
  category: "Access & login",
  description: "I cannot sign in to my account.",
  website: "",
};

function post(fields: Record<string, unknown> = {}, address = ip) {
  return POST(new Request("http://localhost/api/public/requests", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": address + ", 192.0.2.2" },
    body: JSON.stringify({ ...input, token: createRequestToken(Date.now() - 4000), ...fields }),
  }));
}

describe("POST /api/public/requests", () => {
  let mailboxId: string;
  let previousMailboxId: string | null;

  beforeEach(async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "support-request-tests-only-secret");
    previousMailboxId = await getWebFormMailboxSetting();
    const [mailbox] = await db.insert(mailboxConnections).values({
      provider: "microsoft", authMode: "application", mailboxAddress: randomUUID() + "@example.test",
      connectedByUserId: await createTestUser(),
    }).returning();
    mailboxId = mailbox.id;
    await setWebFormMailbox(mailboxId);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    const rows = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.subject, subject));
    if (rows.length) {
      const ids = rows.map(({ id }) => id);
      const runs = await db.select({ jobId: workflowRuns.jobId }).from(workflowRuns).where(inArray(workflowRuns.ticketId, ids));
      const jobs = runs.flatMap(({ jobId }) => jobId ? [jobId] : []);
      if (jobs.length) await (await getBoss()).deleteJob(QUEUES.workflowRun, jobs);
      await db.delete(tickets).where(inArray(tickets.id, ids));
    }
    await db.delete(webSubmissions);
    await db.delete(mailboxConnections).where(eq(mailboxConnections.id, mailboxId));
    if (previousMailboxId) await setWebFormMailbox(previousMailboxId);
  });

  afterAll(stopBoss);

  it("returns field errors for invalid input", async () => {
    const response = await post({ name: "\u0000", email: "invalid", subject: "x".repeat(151), description: "Too short", category: "invalid" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ fields: {
      name: expect.any(String), email: expect.any(String), subject: expect.any(String),
      description: expect.any(String), category: expect.any(String),
    } });
  });

  it("returns a normal receipt for the honeypot without writing anything", async () => {
    const response = await post({ website: "filled", token: "" });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true, reference: expect.stringMatching(/^[A-F0-9]{8}$/) });
    expect(await db.select().from(tickets).where(eq(tickets.subject, subject))).toEqual([]);
    expect(await db.select().from(webSubmissions)).toEqual([]);
  });

  it.each(["early", "expired", "tampered", "future"])("rejects a %s timing token", async (condition) => {
    const now = Date.now();
    const tokens = {
      early: createRequestToken(now),
      expired: createRequestToken(now - 7_201_000),
      tampered: createRequestToken(now - 4000).replace(/\d/, (digit) => digit === "1" ? "2" : "1"),
      future: createRequestToken(now + 1000),
    };
    expect((await post({ token: tokens[condition as keyof typeof tokens] })).status).toBe(400);
    expect(await db.select().from(webSubmissions)).toEqual([]);
  });

  it("returns 503 when there is no active mailbox", async () => {
    const active = await db.select({ id: mailboxConnections.id }).from(mailboxConnections).where(eq(mailboxConnections.status, "active"));
    const ids = active.map(({ id }) => id);
    await db.update(mailboxConnections).set({ status: "disconnected" }).where(inArray(mailboxConnections.id, ids));
    try {
      expect((await post()).status).toBe(503);
      expect(await db.select().from(webSubmissions)).toEqual([]);
    } finally {
      await db.update(mailboxConnections).set({ status: "active" }).where(inArray(mailboxConnections.id, ids));
    }
  });

  it("prefers a configured active mailbox and falls back to a support address", async () => {
    const [preferred] = await db.select().from(mailboxConnections).where(eq(mailboxConnections.id, mailboxId));
    const [fallback] = await db.insert(mailboxConnections).values({
      provider: "microsoft", authMode: "application", mailboxAddress: "Support@" + randomUUID() + ".example.test",
      connectedByUserId: preferred.connectedByUserId, createdAt: new Date(0),
    }).returning();
    try {
      expect(await getWebFormMailbox()).toEqual({ id: mailboxId });
      await db.update(mailboxConnections).set({ status: "disconnected" }).where(eq(mailboxConnections.id, mailboxId));
      expect(await setWebFormMailbox(mailboxId)).toBe(false);
      expect(await getWebFormMailbox()).toEqual({ id: fallback.id });
    } finally {
      await db.delete(mailboxConnections).where(eq(mailboxConnections.id, fallback.id));
    }
  });

  it("creates one inbound message and one queued job per accepted submission", async () => {
    const fields = { name: "Cus\u0000tomer", description: "<b>Cannot sign in</b>\r\nPlease help.\u007F" };
    const responses = await Promise.all([post(fields), post(fields)]);
    expect(responses.map(({ status }) => status)).toEqual([201, 201]);
    const receipts = await Promise.all(responses.map((response) => response.json()));
    const rows = await db.select().from(tickets).where(eq(tickets.subject, subject));
    expect(rows).toHaveLength(2);
    for (const ticket of rows) {
      expect(ticket).toMatchObject({ source: "web", requesterEmail: "customer@example.test",
        mailboxConnectionId: mailboxId, providerThreadId: expect.stringMatching(/^web-/) });
      expect(receipts).toContainEqual({ ok: true, reference: ticket.id.slice(0, 8).toUpperCase() });
      const [message, ...others] = await db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, ticket.id));
      expect(others).toHaveLength(0);
      expect(message).toMatchObject({
        direction: "inbound", senderEmail: "customer@example.test", senderName: "Customer", bodyHtml: null,
        providerMessageId: expect.stringMatching(/^web-/),
        body: "Name: Customer\nOrganisation: Example Org\nCategory: Access & login\n\n<b>Cannot sign in</b>\nPlease help.",
      });
      const runs = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, ticket.id));
      expect(runs).toMatchObject([{ inboundMessageId: message.id, trigger: "new_ticket", status: "queued" }]);
      expect(await (await getBoss()).getJobById(QUEUES.workflowRun, runs[0].jobId!))
        .toMatchObject({ data: { ticketId: ticket.id, runId: runs[0].id } });
    }
    expect(await db.select({ ipHash: webSubmissions.ipHash }).from(webSubmissions)).toEqual(
      Array(2).fill({ ipHash: createHash("sha256").update(ip).digest("hex") }),
    );
  });

  it("enforces five per IP with concurrent requests", async () => {
    const responses = await Promise.all(Array.from({ length: 6 }, (_, i) => post({ email: "user" + i + "@example.test" })));
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 201, 201, 201, 201, 429]);
  });

  it("enforces three per normalized email across different IPs and ignores older rows", async () => {
    await db.insert(webSubmissions).values({ ipHash: "old", email: "customer@example.test", createdAt: new Date(Date.now() - 3_601_000) });
    const responses = await Promise.all(Array.from({ length: 4 }, (_, i) =>
      post({ email: i % 2 ? "customer@example.test" : "Customer@EXAMPLE.test" }, "203.0.113." + (20 + i)),
    ));
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 201, 201, 429]);
  });
});
