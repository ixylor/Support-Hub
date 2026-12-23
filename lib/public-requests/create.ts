import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { and, eq, gte, sql } from "drizzle-orm";
import { lockDb } from "@/lib/db/client";
import { ticketMessages, tickets, webSubmissions } from "@/lib/db/schema";
import { claimWorkflowRun } from "@/lib/workflow/claim-run";
import { getWebFormMailbox } from "./mailbox";
import type { PublicRequest } from "./validation";

export function requestIpHash(headers: Headers): string {
  const first = headers.get("x-forwarded-for")?.split(",", 1)[0].trim() ?? "";
  const version = isIP(first);
  const ip = version === 6 ? new URL("http://[" + first.split("%", 1)[0] + "]").hostname : version === 4 ? first : "unknown";
  return createHash("sha256").update(ip).digest("hex");
}

export function createPublicRequest(request: PublicRequest, ipHash: string) {
  return lockDb.transaction(async (tx) => {
    // Independent lock namespaces keep every submission in IP-then-email order.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('web-request-ip'), hashtext(${ipHash}))`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('web-request-email'), hashtext(${request.email}))`);
    const mailbox = await getWebFormMailbox(tx);
    if (!mailbox) return { status: "unavailable" } as const;

    const recent = gte(webSubmissions.createdAt, sql`statement_timestamp() - interval '1 hour'`);
    const byIp = await tx.select({ id: webSubmissions.id }).from(webSubmissions)
      .where(and(eq(webSubmissions.ipHash, ipHash), recent)).limit(5);
    const byEmail = await tx.select({ id: webSubmissions.id }).from(webSubmissions)
      .where(and(eq(webSubmissions.email, request.email), recent)).limit(3);
    if (byIp.length === 5 || byEmail.length === 3) return { status: "limited" } as const;

    await tx.insert(webSubmissions).values({ ipHash, email: request.email, createdAt: sql`statement_timestamp()` });
    const [ticket] = await tx.insert(tickets).values({
      source: "web",
      mailboxConnectionId: mailbox.id,
      requesterEmail: request.email,
      subject: request.subject,
      providerThreadId: "web-" + randomUUID(),
    }).returning({ id: tickets.id, number: tickets.number });
    await tx.insert(ticketMessages).values({
      ticketId: ticket.id,
      direction: "inbound",
      senderName: request.name,
      senderEmail: request.email,
      providerMessageId: "web-" + randomUUID(),
      body: [
        "Name: " + request.name,
        "Organisation: " + request.organisation,
        "Category: " + request.category,
        "",
        request.description,
      ].join("\n"),
    });
    const claim = await claimWorkflowRun(ticket.id, "new_ticket", tx);
    if (claim.code !== "claimed") throw new Error("A new support request could not claim its workflow.");
    return { status: "created", number: ticket.number } as const;
  });
}
