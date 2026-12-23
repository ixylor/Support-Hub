import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/server";
import { db } from "@/lib/db/client";
import { mailboxConnections, ticketMessages, tickets } from "@/lib/db/schema";
import { listConnectedRecipientAddresses, mailboxRecipientReader } from "@/lib/mail/reply-recipients";
import { displayRecipients, type ReplyRecipients } from "@/lib/mail/recipients";
import { visibilityFilter, type TicketViewer } from "@/lib/tickets/queries";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONCURRENT_READS = 3;

export async function POST(request: Request, { params }: { params: Promise<{ ticketId: string }> }) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
  const { ticketId } = await params;
  const notFound = () => NextResponse.json({ error: "Ticket not found." }, { status: 404 });
  if (!UUID_PATTERN.test(ticketId)) return notFound();
  const viewer = { id: session.user.id, role: (session.user as { role: TicketViewer["role"] }).role };
  const [ticket] = await db.select({ mailboxConnectionId: tickets.mailboxConnectionId, address: mailboxConnections.mailboxAddress })
    .from(tickets).innerJoin(mailboxConnections, eq(tickets.mailboxConnectionId, mailboxConnections.id))
    .where(and(eq(tickets.id, ticketId), visibilityFilter(viewer)));
  if (!ticket) return notFound();

  const [messages, connectedAddresses] = await Promise.all([
    db.select({
      id: ticketMessages.id,
      direction: ticketMessages.direction,
      providerMessageId: ticketMessages.providerMessageId,
      recipients: ticketMessages.recipients,
    }).from(ticketMessages).where(eq(ticketMessages.ticketId, ticketId))
      .orderBy(desc(ticketMessages.sentAt), desc(ticketMessages.id)),
    listConnectedRecipientAddresses(),
  ]);
  const own = new Set([ticket.address, ...connectedAddresses].map((address) => address.toLowerCase()));

  const recipients: Record<string, ReplyRecipients> = {};
  const missing = messages.filter((message) => {
    const saved = message.recipients;
    if (saved) recipients[message.id] = displayRecipients(saved, message.direction, own);
    return !saved;
  });
  const timeout = AbortSignal.timeout(12_000);
  const read = mailboxRecipientReader(ticket.mailboxConnectionId, timeout);
  async function backfill() {
    while (!timeout.aborted) {
      const message = missing.shift();
      if (!message) return;
      const saved = await read(message).catch(() => null);
      if (saved) recipients[message.id] = displayRecipients(saved, message.direction, own);
    }
  }
  await Promise.all(Array.from({ length: Math.min(missing.length, CONCURRENT_READS) }, backfill));
  return NextResponse.json(recipients, { headers: { "Cache-Control": "private, no-store" } });
}
