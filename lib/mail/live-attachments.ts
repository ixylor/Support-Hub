import { and, eq, sql } from "drizzle-orm";
import { auth } from "@/lib/auth/server";
import { db } from "@/lib/db/client";
import { attachments, mailboxConnections, ticketMessages, tickets } from "@/lib/db/schema";
import { AttachmentTooLargeError } from "@/lib/ingestion/attachment-bytes";
import type { AttachmentDownloadOptions, AttachmentRef } from "@/lib/ingestion/provider";
import { getMailProvider } from "@/lib/ingestion/providers";
import { getAccessToken } from "@/lib/mailbox/access-token";
import { getActiveConnectionForMailbox, type MailboxConnection } from "@/lib/mailbox/connection";
import { isMailboxAccessError, MailboxCredentialsError, MailboxRequestError } from "@/lib/mailbox/errors";

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Viewer = { id: string; role: string };

export async function getAttachmentViewer(request: Request): Promise<Viewer | null> {
  const session = await auth.api.getSession({ headers: request.headers });
  return session ? session.user as Viewer : null;
}

export async function findVisibleMail(viewer: Viewer, target: { messageId: string } | { attachmentId: string }) {
  const attachmentId = "attachmentId" in target ? target.attachmentId : null;
  const filter = "messageId" in target ? eq(ticketMessages.id, target.messageId) : eq(attachments.id, target.attachmentId);
  const [mail] = await db.select({
    providerMessageId: ticketMessages.providerMessageId,
    mailbox: mailboxConnections,
    attachment: {
      filename: attachments.filename,
      providerAttachmentId: attachments.providerAttachmentId,
      contentType: attachments.contentType,
      sizeBytes: attachments.sizeBytes,
    },
  }).from(ticketMessages)
    .innerJoin(tickets, eq(tickets.id, ticketMessages.ticketId))
    .innerJoin(mailboxConnections, eq(mailboxConnections.id, tickets.mailboxConnectionId))
    .leftJoin(attachments, attachmentId
      ? and(eq(attachments.ticketMessageId, ticketMessages.id), eq(attachments.id, attachmentId))
      : sql`false`)
    .where(and(filter, viewer.role === "admin" ? undefined : eq(tickets.assignedToUserId, viewer.id)))
    .limit(1);
  return mail;
}

export async function openAttachmentMailbox(message: { mailbox: MailboxConnection; providerMessageId: string }) {
  const mailbox = await getActiveConnectionForMailbox(message.mailbox);
  if (!mailbox) throw new DisconnectedMailboxError();
  const provider = getMailProvider(mailbox.provider);
  let token: Promise<string> | undefined;
  const accessToken = () => token ??= getAccessToken(mailbox);
  const { providerMessageId } = message;
  const { mailboxAddress } = mailbox;
  return {
    id: mailbox.id,
    provider,
    listAttachments: async () => await provider.listAttachments?.(await accessToken(), providerMessageId, mailboxAddress) ?? [],
    listInlineAttachments: async () => provider.listInlineAttachments(await accessToken(), providerMessageId, mailboxAddress),
    download: async (attachment: AttachmentRef, options?: AttachmentDownloadOptions) =>
      provider.downloadAttachment(await accessToken(), providerMessageId, attachment, mailboxAddress, options),
  };
}

class DisconnectedMailboxError extends Error {}

export function attachmentError(error: string, status: number) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}

export function notFound() {
  return attachmentError("Not found", 404);
}

export async function withAttachmentMailbox(id: string, operation: () => Promise<Response>, picture = false) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof DisconnectedMailboxError) return attachmentError("The attachment's mailbox is disconnected.", 503);
    if (error instanceof MailboxCredentialsError) return attachmentError("Mailbox credentials are unavailable.", 503);
    if (picture && isMailboxAccessError(error)) return attachmentError("The attachment's mailbox is disconnected.", 503);
    if (picture && error instanceof AttachmentTooLargeError) return attachmentError("Picture is too large.", 413);
    if (picture && error instanceof MailboxRequestError && error.status === 404) return attachmentError("Picture not found in the mailbox.", 404);
    if (picture && error instanceof Error && error.name === "AbortError") return attachmentError("Picture request canceled.", 499);
    console.error(`Live attachment fetch failed for ${id}:`, error);
    return attachmentError("The attachment could not be fetched from the mailbox.", 502);
  }
}

export function attachmentResponse(
  bytes: Uint8Array, contentType: string, filename: string, inline: boolean, headers?: Record<string, string>,
) {
  const disposition = inline ? "inline" : "attachment";
  const fallback = filename.replace(/[^\x20-\x7e]|[\\"]/g, "_");
  const encoded = encodeURIComponent(filename.toWellFormed()).replace(/['()*]/g, (char) =>
    "%" + char.charCodeAt(0).toString(16).toUpperCase());
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, max-age=0, no-cache",
      ...headers,
    },
  });
}
