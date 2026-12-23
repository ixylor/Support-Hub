import { afterEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  agentPromptVersions,
  agents,
  aiDeployments,
  appSecrets,
  kbChunks,
  kbEntries,
  mailboxConnections,
  ticketApprovals,
  ticketMessages,
  tickets,
  workflowSettings,
} from "./schema";
import { user } from "@/lib/auth/schema";
import { createTestTicket } from "@/lib/test-helpers/tickets";

describe("domain schema", () => {
  it("exposes the columns the review dashboard will rely on", () => {
    expect(Object.keys(tickets)).toEqual(
      expect.arrayContaining(["status", "category", "priority"])
    );
  });

  it("stores OAuth credentials as an encrypted value, never plaintext", () => {
    expect(Object.keys(appSecrets)).toEqual(
      expect.arrayContaining(["key", "encryptedValue"])
    );
    expect(Object.keys(appSecrets)).not.toContain("value");
  });

  it("supports a per-provider sync checkpoint on the mailbox connection", () => {
    expect(Object.keys(mailboxConnections)).toEqual(
      expect.arrayContaining(["syncCursor"])
    );
  });

  it("threads tickets by mailbox connection and provider thread id", () => {
    expect(Object.keys(tickets)).toEqual(
      expect.arrayContaining(["mailboxConnectionId", "providerThreadId"])
    );
  });

  it("dedupes ingested messages by provider message id", () => {
    expect(Object.keys(ticketMessages)).toEqual(
      expect.arrayContaining(["providerMessageId"])
    );
  });
});

describe("ai_deployments", () => {
  async function createAdmin(): Promise<string> {
    const [row] = await db
      .insert(user)
      .values({
        id: `ai-deployments-test-${crypto.randomUUID()}`,
        name: "Schema Test Admin",
        email: `ai-deployments-test-${crypto.randomUUID()}@example.com`,
        role: "admin",
      })
      .returning({ id: user.id });
    return row.id;
  }

  afterEach(async () => {
    await db.delete(aiDeployments);
  });

  it("allows only one active deployment per role", async () => {
    const adminId = await createAdmin();

    await db.insert(aiDeployments).values({
      role: "embedding",
      deploymentName: "text-embedding-3-small",
      modelName: "text-embedding-3-small",
      dimensions: 1536,
      isActive: true,
      updatedByUserId: adminId,
    });

    await expect(
      db.insert(aiDeployments).values({
        role: "embedding",
        deploymentName: "text-embedding-3-large",
        modelName: "text-embedding-3-large",
        dimensions: 3072,
        isActive: true,
        updatedByUserId: adminId,
      })
    ).rejects.toThrow();
  });

  it("allows many inactive deployments for the same role", async () => {
    const adminId = await createAdmin();

    await db.insert(aiDeployments).values([
      {
        role: "chat",
        deploymentName: "gpt-4.1",
        modelName: "gpt-4.1",
        isActive: false,
        updatedByUserId: adminId,
      },
      {
        role: "chat",
        deploymentName: "gpt-4.1-mini",
        modelName: "gpt-4.1-mini",
        isActive: false,
        updatedByUserId: adminId,
      },
    ]);

    const rows = await db.select().from(aiDeployments);
    expect(rows).toHaveLength(2);
  });

  it("allows one active deployment in each distinct role", async () => {
    const adminId = await createAdmin();

    await db.insert(aiDeployments).values([
      { role: "chat", deploymentName: "gpt-4.1", modelName: "gpt-4.1", isActive: true, updatedByUserId: adminId },
      { role: "embedding", deploymentName: "embed", modelName: "text-embedding-3-small", dimensions: 1536, isActive: true, updatedByUserId: adminId },
    ]);

    const rows = await db.select().from(aiDeployments);
    expect(rows).toHaveLength(2);
  });
});

describe("kb_entries and kb_chunks", () => {
  afterEach(async () => {
    await db.delete(kbEntries);
  });

  it("defaults a new entry to pending with empty tags", async () => {
    const [entry] = await db
      .insert(kbEntries)
      .values({ title: "Refund policy", sourceType: "article", content: "Body" })
      .returning();

    expect(entry.status).toBe("pending");
    expect(entry.tags).toEqual([]);
    expect(entry.content).toBe("Body");
  });

  it("deletes chunks when their entry is deleted", async () => {
    const [entry] = await db
      .insert(kbEntries)
      .values({ title: "Cascade test", sourceType: "article", content: "body" })
      .returning();

    await db.insert(kbChunks).values({
      kbEntryId: entry.id,
      chunkIndex: 0,
      chunkText: "body",
      embedding: Array.from({ length: 1536 }, () => 0),
    });

    await db.delete(kbEntries).where(eq(kbEntries.id, entry.id));

    const remaining = await db.select().from(kbChunks).where(eq(kbChunks.kbEntryId, entry.id));
    expect(remaining).toHaveLength(0);
  });

  it("generates a search vector from the chunk text", async () => {
    const [entry] = await db
      .insert(kbEntries)
      .values({ title: "Search vector test", sourceType: "article", content: "body" })
      .returning();

    await db.insert(kbChunks).values({
      kbEntryId: entry.id,
      chunkIndex: 0,
      chunkText: "Refunds are issued within fourteen days",
      embedding: Array.from({ length: 1536 }, () => 0),
    });

    const result = await db.execute(sql`
      SELECT count(*)::int AS hits
      FROM kb_chunks
      WHERE search_vector @@ plainto_tsquery('english', 'refund')
    `);

    expect(result[0].hits).toBe(1);
  });
});

describe("agents schema", () => {
  it("seeds exactly the five fixed agent roles", async () => {
    const rows = await db.select({ key: agents.key }).from(agents).orderBy(agents.key);

    expect(rows.map((row) => row.key)).toEqual([
      "drafter",
      "info_requester",
      "router",
      "triage",
      "manual_writer",
    ]);
  });

  it("gives every seeded agent an active version 1 prompt", async () => {
    const rows = await db
      .select({ agentId: agentPromptVersions.agentId, version: agentPromptVersions.version })
      .from(agentPromptVersions)
      .where(eq(agentPromptVersions.isActive, true));

    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.version === 1)).toBe(true);
  });

  it("refuses a second active prompt version for the same agent", async () => {
    const [agent] = await db.select({ id: agentPromptVersions.agentId }).from(agentPromptVersions)
      .where(eq(agentPromptVersions.isActive, true)).limit(1);

    // drizzle-postgres-js wraps the driver error in a "Failed query: ..."
    // message and puts the actual Postgres reason on `.cause` — assert on
    // that, not the wrapper, to check the constraint that actually fired.
    let thrown: unknown;
    try {
      await db.insert(agentPromptVersions).values({
        agentId: agent.id,
        content: "a competing prompt",
        version: 2,
        isActive: true,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    const cause = (thrown as { cause?: unknown }).cause;
    expect(cause).toBeInstanceOf(Error);
    expect((cause as Error).message).toMatch(/agent_prompt_versions_one_active_per_agent/);
  });
});

describe("workflow schema", () => {
  it("allows the triaged_out ticket status", async () => {
    const ticketId = await createTestTicket({ status: "triaged_out" });
    const [row] = await db
      .select({ status: tickets.status })
      .from(tickets)
      .where(eq(tickets.id, ticketId));

    expect(row.status).toBe("triaged_out");
  });

  it("refuses two pending approvals on one graph thread", async () => {
    const ticketId = await createTestTicket({});

    await db.insert(ticketApprovals).values({
      ticketId,
      graphThreadId: "thread-1",
      kind: "send_email",
      proposal: { draftId: "d-1" },
      confidence: "0.9",
      status: "pending",
    });

    // drizzle-postgres-js wraps the driver error in a "Failed query: ..."
    // message and puts the actual Postgres reason on `.cause` — assert on
    // that, not the wrapper, to check the constraint that actually fired.
    let thrown: unknown;
    try {
      await db.insert(ticketApprovals).values({
        ticketId,
        graphThreadId: "thread-1",
        kind: "close",
        proposal: { sentMessageId: "m-1" },
        confidence: "0.9",
        status: "pending",
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    const cause = (thrown as { cause?: unknown }).cause;
    expect(cause).toBeInstanceOf(Error);
    expect((cause as Error).message).toMatch(/ticket_approvals_one_pending_per_thread/);
  });

  it("allows a second approval once the first is decided", async () => {
    const ticketId = await createTestTicket({});

    const [first] = await db
      .insert(ticketApprovals)
      .values({
        ticketId,
        graphThreadId: "thread-2",
        kind: "send_email",
        proposal: { draftId: "d-1" },
        confidence: "0.9",
        status: "pending",
      })
      .returning({ id: ticketApprovals.id });

    await db
      .update(ticketApprovals)
      .set({ status: "decided", decision: "approve", decidedAt: new Date() })
      .where(eq(ticketApprovals.id, first.id));

    await expect(
      db.insert(ticketApprovals).values({
        ticketId,
        graphThreadId: "thread-2",
        kind: "close",
        proposal: { sentMessageId: "m-1" },
        confidence: "0.9",
        status: "pending",
      })
    ).resolves.toBeDefined();
  });

  it("seeds exactly one workflow settings row", async () => {
    const rows = await db.select().from(workflowSettings);

    expect(rows).toHaveLength(1);
    expect(rows[0].requireApproval).toBe(true);
  });

  it("refuses a second workflow settings row", async () => {
    // drizzle-postgres-js wraps the driver error in a "Failed query: ..."
    // message and puts the actual Postgres reason on `.cause` — assert on
    // that, not the wrapper, to check the constraint that actually fired.
    let thrown: unknown;
    try {
      await db.insert(workflowSettings).values({
        isEnabled: true,
        requireApproval: true,
        autoSendMinConfidence: "0.8",
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    const cause = (thrown as { cause?: unknown }).cause;
    expect(cause).toBeInstanceOf(Error);
    expect((cause as Error).message).toMatch(/workflow_settings_singleton/);
  });
});
