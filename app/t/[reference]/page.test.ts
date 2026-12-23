import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { tickets } from "@/lib/db/schema";
import { createTestTicket } from "@/lib/test-helpers/tickets";
import { createTestUser } from "@/lib/test-helpers/users";
import TicketNumberPage from "./page";

const { session } = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("not found"); },
  redirect: (url: string) => { throw new Error(url); },
}));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: session } } }));

let ticket: { id: string; number: number };
let agent: string;
beforeEach(async () => {
  agent = await createTestUser();
  const id = await createTestTicket({});
  [ticket] = await db.update(tickets).set({ assignedToUserId: agent }).where(eq(tickets.id, id)).returning();
});

afterEach(async () => {
  await db.delete(tickets).where(eq(tickets.id, ticket.id));
});

const open = (reference: string) => TicketNumberPage({ params: Promise.resolve({ reference }) });

it("opens both forms for an assigned agent", async () => {
  session.mockResolvedValue({ user: { id: agent, role: "agent" } });
  for (const reference of [String(ticket.number), "IMD-" + ticket.number]) {
    await expect(open(reference)).rejects.toThrow("/dashboard/tickets/" + ticket.id);
  }
});

it("uses the same not-found page for invalid, missing, and invisible tickets", async () => {
  session.mockResolvedValue({ user: { id: await createTestUser(), role: "agent" } });
  for (const reference of ["no-ticket", "2147483647", "IMD-" + ticket.number]) {
    await expect(open(reference)).rejects.toThrow("not found");
  }
});

it("keeps the destination through sign-in", async () => {
  session.mockResolvedValue(null);
  await expect(open(String(ticket.number))).rejects.toThrow("/login?ticket=" + ticket.number);
});
