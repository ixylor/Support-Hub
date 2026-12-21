import { asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mailboxConnections, supportSettings } from "@/lib/db/schema";
import type { TicketTransaction } from "@/lib/tickets/locks";

export async function getWebFormMailboxSetting(): Promise<string | null> {
  const [setting] = await db.select().from(supportSettings).where(eq(supportSettings.id, 1));
  return setting?.webFormMailboxConnectionId ?? null;
}

export async function getWebFormMailbox(transaction?: TicketTransaction) {
  const query = (transaction ?? db).select({ id: mailboxConnections.id }).from(mailboxConnections)
    .where(eq(mailboxConnections.status, "active"))
    .orderBy(
      desc(sql`(${mailboxConnections.id} IS NOT DISTINCT FROM (SELECT ${supportSettings.webFormMailboxConnectionId} FROM ${supportSettings} WHERE ${supportSettings.id} = 1))`),
      desc(sql`(lower(${mailboxConnections.mailboxAddress}) LIKE 'support@%')`),
      asc(mailboxConnections.createdAt),
      asc(mailboxConnections.id),
    ).limit(1);
  const [mailbox] = await (transaction ? query.for("share") : query);
  return mailbox ?? null;
}

export async function setWebFormMailbox(mailboxId: string | null): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (mailboxId) {
      const [active] = await tx.select({ status: mailboxConnections.status }).from(mailboxConnections)
        .where(eq(mailboxConnections.id, mailboxId)).for("share");
      if (active?.status !== "active") return false;
    }
    await tx.insert(supportSettings).values({ webFormMailboxConnectionId: mailboxId })
      .onConflictDoUpdate({ target: supportSettings.id, set: { webFormMailboxConnectionId: mailboxId } });
    return true;
  });
}
