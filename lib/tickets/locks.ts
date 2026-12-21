import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { tickets } from "@/lib/db/schema";

export type TicketTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function lockTicket(tx: TicketTransaction, ticketId: string) {
  const [ticket] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).for("update");
  return ticket;
}

export async function lockReplyDelivery(tx: TicketTransaction, ticketId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"reply:" + ticketId.toLowerCase()}, 0))`);
}

export async function tryDraftLock(tx: TicketTransaction, ticketId: string) {
  const [lock] = await tx.execute<{ acquired: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${"draft:" + ticketId.toLowerCase()}, 0)) as acquired`
  );
  return lock.acquired;
}

export async function isDraftInFlight(ticketId: string) {
  const [row] = await db.execute<{ busy: boolean }>(sql`select exists (
    select 1 from pg_locks
    where locktype = 'advisory' and granted and objsubid = 1
      and database = (select oid from pg_database where datname = current_database())
      and ((classid::bigint << 32) | objid::bigint) = hashtextextended(${"draft:" + ticketId.toLowerCase()}, 0)
  ) as busy`);
  return row.busy;
}
