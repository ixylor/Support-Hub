import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { user } from "@/lib/auth/schema";
import { agents, llmLogs, mailboxConnections, ticketApprovals, ticketMessages, tickets, workflowRuns } from "@/lib/db/schema";
import { addInboundMessage, createTestTicket } from "@/lib/test-helpers/tickets";
import { createTestUser } from "@/lib/test-helpers/users";
import type { TicketActivity } from "@/lib/tickets/activity";
import { GET } from "./route";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession } } }));

const request = () => new Request("http://localhost/api/tickets/activity");

describe("GET /api/tickets/activity", () => {
  let own: string;
  let other: string;
  let filed: string;
  let agent: string;

  beforeEach(async () => {
    agent = await createTestUser("agent");
    own = await createTestTicket({ subject: "Visible email" });
    other = await createTestTicket({ subject: "Other email" });
    filed = await createTestTicket({ status: "triaged_out" });
    await db.update(tickets).set({ assignedToUserId: agent }).where(eq(tickets.id, own));
    await db.update(tickets).set({ assignedToUserId: agent }).where(eq(tickets.id, filed));
    getSession.mockResolvedValue({ user: { id: agent, role: "agent" } });
  });

  afterEach(async () => {
    for (const id of [own, other, filed]) await db.delete(tickets).where(eq(tickets.id, id));
    await db.delete(user).where(eq(user.id, agent));
  });

  async function activity(): Promise<TicketActivity> {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    return response.json();
  }

  it("requires a session and keeps the error out of caches", async () => {
    getSession.mockResolvedValue(null);
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("limits active tickets and version changes to the viewer's visible list", async () => {
    for (const id of [own, other, filed]) {
      const inboundMessageId = await addInboundMessage(id, "Customer email");
      await db.insert(workflowRuns).values({ ticketId: id, inboundMessageId, trigger: "new_ticket" });
    }
    const agentActivity = await activity();
    expect(agentActivity.processing.map(({ id }) => id)).toEqual([own]);
    expect(agentActivity.processing[0]).toMatchObject({ status: "queued", step: null });
    expect(JSON.stringify(agentActivity)).not.toContain("Customer email");
    expect(JSON.stringify(agentActivity)).not.toContain(other);
    await db.update(tickets).set({ priority: "urgent" }).where(eq(tickets.id, other));
    await db.update(tickets).set({ priority: "urgent" }).where(eq(tickets.id, filed));
    expect((await activity()).version).toBe(agentActivity.version);

    getSession.mockResolvedValue({ user: { id: agent, role: "admin" } });
    const adminActivity = await activity();
    expect(adminActivity.processing.map(({ id }) => id)).toEqual(expect.arrayContaining([own, other, filed]));

    getSession.mockResolvedValue({ user: { id: agent, role: "agent" } });
    await db.update(tickets).set({ assignedToUserId: null }).where(eq(tickets.id, own));
    const removed = await activity();
    expect(removed.processing).toEqual([]);
    expect(removed.version).not.toBe(agentActivity.version);
  });

  it("changes its version for each kind of visible write", async () => {
    let version = (await activity()).version;
    async function verifyChange() {
      const next = (await activity()).version;
      expect(next).not.toBe(version);
      expect((await activity()).version).toBe(next);
      version = next;
    }

    const inboundMessageId = await addInboundMessage(own, "Customer email");
    await verifyChange();
    const [reply] = await db.insert(ticketMessages).values({
      ticketId: own, direction: "outbound", delivery: "drafted", senderEmail: "support@example.test",
      body: "Reply", providerMessageId: crypto.randomUUID(),
    }).returning({ id: ticketMessages.id });
    await verifyChange();
    await db.update(ticketMessages).set({ delivery: "sent" }).where(eq(ticketMessages.id, reply.id));
    await verifyChange();
    await db.update(ticketMessages).set({ body: "Edited reply" }).where(eq(ticketMessages.id, reply.id));
    await verifyChange();

    const [run] = await db.insert(workflowRuns).values({
      ticketId: own, inboundMessageId, trigger: "new_ticket",
    }).returning({ id: workflowRuns.id });
    await verifyChange();
    await db.update(workflowRuns).set({ status: "running", startedAt: new Date() }).where(eq(workflowRuns.id, run.id));
    await verifyChange();
    expect((await activity()).processing[0]).toMatchObject({ status: "running", step: "reading" });

    const [approval] = await db.insert(ticketApprovals).values({
      ticketId: own, graphThreadId: `ticket:${own}:inbound:${inboundMessageId}`,
      kind: "send_email", confidence: "0.9", proposal: { body: "Pending reply" },
    }).returning({ id: ticketApprovals.id });
    await verifyChange();
    await db.update(ticketApprovals).set({ status: "decided", decision: "approve", decidedAt: new Date() })
      .where(eq(ticketApprovals.id, approval.id));
    await verifyChange();
    await db.update(workflowRuns).set({ jobId: approval.id }).where(eq(workflowRuns.id, run.id));
    await verifyChange();
    expect((await activity()).processing[0]).toMatchObject({ status: "running", step: "sending" });

    await db.update(tickets).set({ status: "waiting_on_customer" }).where(eq(tickets.id, own));
    await verifyChange();
    await db.update(tickets).set({ priority: "high" }).where(eq(tickets.id, own));
    await verifyChange();
    await db.update(tickets).set({ category: "technical" }).where(eq(tickets.id, own));
    await verifyChange();

    getSession.mockResolvedValue({ user: { id: agent, role: "admin" } });
    version = (await activity()).version;
    await db.update(tickets).set({ assignedToUserId: null }).where(eq(tickets.id, own));
    await verifyChange();
  });

  it("returns live mailbox checks and processing steps without changing the version", async () => {
    const [ticket] = await db.select({ mailboxId: tickets.mailboxConnectionId }).from(tickets).where(eq(tickets.id, own));
    const [mailbox] = await db.select({ lastPolledAt: mailboxConnections.lastPolledAt })
      .from(mailboxConnections).where(eq(mailboxConnections.id, ticket.mailboxId));
    const [router] = await db.select({ id: agents.id }).from(agents).where(eq(agents.key, "router"));
    const inboundMessageId = await addInboundMessage(own, "Customer email");
    const graphThreadId = `ticket:${own}:inbound:${inboundMessageId}`;
    await db.insert(workflowRuns).values({
      ticketId: own, inboundMessageId, trigger: "new_ticket", status: "running", startedAt: new Date(),
    });
    const baseline = await activity();
    expect(baseline.processing[0].step).toBe("reading");

    const checkedAt = new Date();
    try {
      await db.update(mailboxConnections).set({ lastPolledAt: checkedAt }).where(eq(mailboxConnections.id, ticket.mailboxId));
      const checked = await activity();
      expect(checked.version).toBe(baseline.version);
      expect(Object.keys(checked.mailboxChecks)).toEqual([ticket.mailboxId]);
      expect(new Date(checked.mailboxChecks[ticket.mailboxId]!).toISOString()).toBe(checkedAt.toISOString());

      await db.insert(llmLogs).values({
        ticketId: own, agentId: router.id, graphThreadId, prompt: "Route this email", response: "Draft", model: "test",
      });
      const logged = await activity();
      expect(logged.version).toBe(baseline.version);
      expect(logged.processing[0].step).toBe("writing");
    } finally {
      await db.update(mailboxConnections).set({ lastPolledAt: mailbox.lastPolledAt })
        .where(eq(mailboxConnections.id, ticket.mailboxId));
    }
  });
});
