import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { attachments } from "@/lib/db/schema";
import { mediaType, normalizeContentId, rasterImageType } from "@/lib/mail/inline-picture";
import { getInlinePicturePlan } from "@/lib/mail/inline-picture-plan";
import {
  attachmentError, attachmentResponse, getAttachmentViewer, notFound, openAttachmentMailbox,
  findVisibleMail, UUID_PATTERN, withAttachmentMailbox,
} from "@/lib/mail/live-attachments";

export async function GET(request: Request, { params }: { params: Promise<{ messageId: string }> }) {
  const viewer = await getAttachmentViewer(request);
  if (!viewer) return attachmentError("Unauthorized", 401);

  const { messageId } = await params;
  const contentId = normalizeContentId(new URL(request.url).searchParams.get("cid") ?? "");
  if (!UUID_PATTERN.test(messageId) || !contentId) return notFound();

  const message = await findVisibleMail(viewer, { messageId });
  if (!message) return notFound();

  return withAttachmentMailbox(messageId, async () => {
    const mailbox = await openAttachmentMailbox(message);
    const plan = await getInlinePicturePlan(
      JSON.stringify([mailbox.id, messageId, message.providerMessageId]), mailbox.listInlineAttachments,
    );
    const picture = plan.get(contentId);
    if (!picture) return attachmentError("Picture not found in the mailbox.", 404);
    if (picture === "unsupported") return attachmentError("Picture format is unsupported.", 415);
    if (picture === "oversize") return attachmentError("Picture exceeds the email's picture limits.", 413);

    const { attachment, maxBytes } = picture;
    request.signal.throwIfAborted();
    const bytes = await mailbox.download(attachment, { maxBytes, signal: request.signal });
    if (bytes.byteLength > maxBytes) return attachmentError("Picture is too large.", 413);
    const mime = rasterImageType(bytes);
    if (!mime || mime !== mediaType(attachment.contentType)) return attachmentError("Picture format is unsupported.", 415);

    const rows = await db.select({ id: attachments.id }).from(attachments).where(and(
      eq(attachments.ticketMessageId, messageId),
      eq(attachments.providerAttachmentId, attachment.id),
    ));
    return attachmentResponse(bytes, mime, attachment.filename, true, {
      "Cache-Control": "private, max-age=3600",
      "Vary": "Cookie, Authorization",
      "X-Picture-Attachment-Ids": rows.map(({ id }) => id).join(","),
    });
  }, true);
}
