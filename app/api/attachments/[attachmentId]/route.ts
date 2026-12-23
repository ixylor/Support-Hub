import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { attachments } from "@/lib/db/schema";
import {
  attachmentResponse, getAttachmentViewer, notFound, openAttachmentMailbox,
  findVisibleMail, UUID_PATTERN, withAttachmentMailbox,
} from "@/lib/mail/live-attachments";
import { mediaType, RASTER_IMAGE_TYPES } from "@/lib/mail/inline-picture";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ attachmentId: string }> },
) {
  const viewer = await getAttachmentViewer(request);
  if (!viewer) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { attachmentId } = await params;
  if (!UUID_PATTERN.test(attachmentId)) return notFound();

  const mail = await findVisibleMail(viewer, { attachmentId });
  const attachment = mail?.attachment;
  if (!mail || !attachment) return notFound();

  return withAttachmentMailbox(attachmentId, async () => {
    const mailbox = await openAttachmentMailbox(mail);
    let providerAttachmentId = attachment.providerAttachmentId;
    if (!providerAttachmentId) {
      // Backfill only when the stored metadata identifies one attachment.
      const candidates = (await mailbox.listAttachments())
        .filter((candidate) => candidate.filename === attachment.filename)
        .filter((candidate) => candidate.contentType === attachment.contentType)
        .filter((candidate) => !attachment.sizeBytes || candidate.sizeBytes === attachment.sizeBytes);
      if (candidates.length !== 1) return notFound();
      providerAttachmentId = candidates[0].id;
      await db.update(attachments).set({ providerAttachmentId }).where(eq(attachments.id, attachmentId));
    }
    const bytes = await mailbox.download({
      id: providerAttachmentId,
      filename: attachment.filename,
      contentType: attachment.contentType,
    });
    const mime = mediaType(attachment.contentType);
    return attachmentResponse(bytes, attachment.contentType, attachment.filename,
      RASTER_IMAGE_TYPES.has(mime) || mime === "application/pdf");
  });
}
