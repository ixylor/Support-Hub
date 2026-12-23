import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mailboxConnections, ticketMessages } from "@/lib/db/schema";
import { getMailProvider } from "@/lib/ingestion/providers";
import { getAccessToken } from "@/lib/mailbox/access-token";
import { getActiveConnectionForMailbox, getMailboxConnection } from "@/lib/mailbox/connection";
import { canReadMessageRecipients, defaultReplyRecipients, type MessageRecipients, type RecipientDefaults } from "./recipients";

type RecipientMessage = {
  id: string;
  providerMessageId: string;
  recipients: MessageRecipients | null;
};

const pendingReads = new Map<string, Promise<MessageRecipients | null>>();

export function mailboxRecipientReader(mailboxConnectionId: string, signal = AbortSignal.timeout(12_000)) {
  const connect = async () => {
    const mailbox = await getMailboxConnection(mailboxConnectionId);
    const active = mailbox && await getActiveConnectionForMailbox(mailbox);
    if (!active) throw new Error("The mailbox is unavailable.");
    signal.throwIfAborted();
    return { provider: getMailProvider(active.provider), address: active.mailboxAddress, token: await getAccessToken(active) };
  };
  let connection: ReturnType<typeof connect> | undefined;

  async function readAndSave({ id, providerMessageId }: RecipientMessage) {
    const current = async () => {
      const [row] = await db.select({ recipients: ticketMessages.recipients }).from(ticketMessages).where(eq(ticketMessages.id, id));
      return row;
    };
    const row = await current();
    if (!row || row.recipients) return row?.recipients ?? null;
    signal.throwIfAborted();
    const { provider, token, address } = await (connection ??= connect());
    signal.throwIfAborted();
    const recipients = await provider.getRecipients(token, providerMessageId, address, signal);
    signal.throwIfAborted();
    const [saved] = await db.update(ticketMessages).set({ recipients })
      .where(and(eq(ticketMessages.id, id), eq(ticketMessages.providerMessageId, providerMessageId), isNull(ticketMessages.recipients)))
      .returning({ recipients: ticketMessages.recipients });
    return saved?.recipients ?? (await current())?.recipients ?? null;
  }

  return async (message: RecipientMessage) => {
    if (message.recipients) return message.recipients;
    if (!canReadMessageRecipients(message.providerMessageId)) return null;
    signal.throwIfAborted();
    const key = JSON.stringify([message.id, message.providerMessageId]);
    let read = pendingReads.get(key);
    if (!read) {
      read = readAndSave(message).finally(() => pendingReads.delete(key));
      pendingReads.set(key, read);
    }
    const pending = read;
    return new Promise<MessageRecipients | null>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  };
}

export async function listConnectedRecipientAddresses() {
  const mailboxes = await db.select({ address: mailboxConnections.mailboxAddress, delegatedVia: mailboxConnections.delegatedVia })
    .from(mailboxConnections).where(ne(mailboxConnections.status, "disconnected"));
  return mailboxes.flatMap(({ address, delegatedVia }) => delegatedVia ? [address, delegatedVia] : [address]);
}

export async function loadReplyRecipients(ticket: {
  id: string;
  source: "email" | "web";
  requesterEmail: string;
  mailboxConnectionId: string;
  mailbox: { address: string };
}): Promise<RecipientDefaults> {
  const context = { ...ticket, mailboxAddress: ticket.mailbox.address };
  const fallback = defaultReplyRecipients(context, [], []);
  if (ticket.source === "web") return { recipients: fallback, unavailable: false };
  const [thread, own] = await Promise.all([
    db.select({
      id: ticketMessages.id,
      direction: ticketMessages.direction,
      providerMessageId: ticketMessages.providerMessageId,
      recipients: ticketMessages.recipients,
    }).from(ticketMessages).where(and(eq(ticketMessages.ticketId, ticket.id),
      sql`${ticketMessages.delivery} IS DISTINCT FROM 'drafted' AND ${ticketMessages.delivery} IS DISTINCT FROM 'discarded'`))
      .orderBy(asc(ticketMessages.sentAt), asc(ticketMessages.id)),
    listConnectedRecipientAddresses(),
  ]);
  const newest = thread.findLast(({ direction }) => direction === "inbound");
  const latest = thread.at(-1);
  if (!newest || !latest) return { recipients: fallback, unavailable: false };
  try {
    const readRecipients = mailboxRecipientReader(ticket.mailboxConnectionId);
    const [inboundRecipients, latestRecipients] = await Promise.all([
      readRecipients(newest), latest === newest ? Promise.resolve(null) : readRecipients(latest),
    ]);
    const messages = [{ ...newest, recipients: inboundRecipients }];
    if (latest !== newest) messages.push({ ...latest, recipients: latestRecipients });
    if (messages.some(({ recipients }) => !recipients)) return { recipients: fallback, unavailable: true };
    return { recipients: defaultReplyRecipients(context, messages, own), unavailable: false };
  } catch {
    return { recipients: fallback, unavailable: true };
  }
}
