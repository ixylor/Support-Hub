import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { tickets } from "@/lib/db/schema";

export async function markWaitingForCustomer(
  ticketId: string,
  writer: Pick<typeof db, "update"> = db,
  expectedStatus?: typeof tickets.$inferSelect.status,
): Promise<void> {
  await writer.update(tickets).set({ status: "waiting_on_customer" }).where(and(
    eq(tickets.id, ticketId),
    expectedStatus ? eq(tickets.status, expectedStatus) : undefined,
  ));
}
