import { and, eq } from "drizzle-orm";
import { tickets } from "@/lib/db/schema";
import type { TicketTransaction } from "@/lib/tickets/locks";
import { ticketReference } from "@/lib/tickets/reference";

export function webReplySubject(number: number, subject: string, legacyTicketId?: string): string {
  const reference = legacyTicketId ? "#" + legacyTicketId.slice(0, 8).toUpperCase() : ticketReference(number);
  return "Re: " + subject + " [" + reference + "]";
}

export async function bindWebReplyThread(
  tx: TicketTransaction,
  ticketId: string,
  providerThreadId: string | undefined,
  messageIdHeader: string | null,
): Promise<void> {
  if (!providerThreadId) return;
  try {
    await tx.transaction(async (savepoint) => {
      await savepoint.update(tickets).set({ providerThreadId })
        .where(and(eq(tickets.id, ticketId), eq(tickets.source, "web")));
    });
  } catch (error) {
    const cause = (error instanceof Error ? error.cause ?? error : error) as {
      code?: string; constraint_name?: string;
    } | null;
    if (cause?.code !== "23505" || cause.constraint_name !== "tickets_one_per_thread" || !messageIdHeader) throw error;
    // A shared provider conversation keeps its existing owner. Ingestion
    // checks the stored outbound Message-ID before the provider thread ID.
  }
}
