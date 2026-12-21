import { db } from "@/lib/db/client";

const MAILBOX_POLL_LOCK = 1364348964;

export async function withMailboxPollLock<T>(run: () => Promise<T>): Promise<T | { skipped: true }> {
  // Pin the session for the lock and unlock, including with a transaction-mode pooler.
  const result = await db.$client.begin(async (sql) => {
    const [{ acquired }] = await sql<{ acquired: boolean }[]>`
      SELECT pg_try_advisory_lock(${MAILBOX_POLL_LOCK}::bigint) AS acquired
    `;
    if (!acquired) return null;
    try {
      return { value: await run() };
    } finally {
      await sql`SELECT pg_advisory_unlock(${MAILBOX_POLL_LOCK}::bigint)`;
    }
  });
  return result ? result.value : { skipped: true };
}
