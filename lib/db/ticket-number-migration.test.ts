import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { db } from "@/lib/db/client";

it.each([false, true])("numbers old and new tickets in order (existing rows: %s)", async (existing) => {
  const migration = await readFile("drizzle/0027_ticket_numbers_and_recipients.sql", "utf8");
  await db.transaction(async (tx) => {
    await tx.execute(sql`CREATE TEMP TABLE tickets (id uuid PRIMARY KEY, created_at timestamptz NOT NULL) ON COMMIT DROP`);
    await tx.execute(sql`CREATE TEMP TABLE ticket_messages (id integer PRIMARY KEY) ON COMMIT DROP`);
    if (existing) {
      await tx.execute(sql`INSERT INTO tickets VALUES
        ('00000000-0000-0000-0000-000000000002', '2026-01-02'),
        ('00000000-0000-0000-0000-000000000003', '2026-01-01'),
        ('00000000-0000-0000-0000-000000000001', '2026-01-02')`);
      await tx.execute(sql`INSERT INTO ticket_messages VALUES (1)`);
    }

    await tx.execute(sql.raw(migration));

    if (existing) {
      const rows = await tx.execute<{ number: number }>(sql`SELECT number FROM tickets ORDER BY created_at, id`);
      expect(rows.map(({ number }) => number)).toEqual([1001, 1002, 1003]);
      expect(await tx.execute(sql`SELECT recipients FROM ticket_messages`)).toMatchObject([{ recipients: null }]);
    }
    const rows = await tx.execute<{ number: number }>(sql`INSERT INTO tickets (id, created_at)
      VALUES ('00000000-0000-0000-0000-000000000004', now()) RETURNING number`);
    expect(rows[0].number).toBe(existing ? 1004 : 1001);
  });
});
