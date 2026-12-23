import type { InlineAttachmentRef } from "@/lib/ingestion/provider";
import {
  MAX_MESSAGE_PICTURE_BYTES, MAX_MESSAGE_PICTURES, MAX_PICTURE_BYTES, mediaType,
  normalizeContentId, RASTER_IMAGE_TYPES,
} from "./inline-picture";

type PictureEntry = { attachment: InlineAttachmentRef; maxBytes: number } | "unsupported" | "oversize";
type PicturePlan = Map<string, PictureEntry>;

export function planInlinePictures(attachments: InlineAttachmentRef[]): PicturePlan {
  const matches = new Map<string, InlineAttachmentRef | null>();
  for (const attachment of attachments) {
    const id = normalizeContentId(attachment.contentId);
    if (id && !matches.get(id)) {
      matches.set(id, RASTER_IMAGE_TYPES.has(mediaType(attachment.contentType)) ? attachment : null);
    }
  }
  const plan: PicturePlan = new Map();
  let used = 0;
  let count = 0;
  for (const id of [...matches.keys()].sort()) {
    const attachment = matches.get(id);
    if (!attachment) {
      plan.set(id, "unsupported");
      continue;
    }
    const embeddedSize = attachment.embeddedData === undefined ? 0 : Buffer.byteLength(attachment.embeddedData, "base64url");
    const declaredSize = attachment.sizeBytes;
    const plannedBytes = Math.max(embeddedSize, declaredSize && declaredSize > 0 ? declaredSize : embeddedSize || MAX_PICTURE_BYTES);
    if (embeddedSize > MAX_PICTURE_BYTES || count === MAX_MESSAGE_PICTURES || used + plannedBytes > MAX_MESSAGE_PICTURE_BYTES) {
      plan.set(id, "oversize");
      continue;
    }
    used += plannedBytes;
    count++;
    plan.set(id, { attachment, maxBytes: MAX_PICTURE_BYTES });
  }
  return plan;
}

const LIST_TTL = 5 * 60 * 1000;
const MAX_LISTS = 64;
const MAX_LIST_CACHE_BYTES = 32 * 1024 * 1024;
const listings = new Map<string, { expires: number; bytes: number; plan: Promise<PicturePlan> }>();
let listingBytes = 0;

function forget(key: string) {
  listingBytes -= listings.get(key)?.bytes ?? 0;
  listings.delete(key);
}

export function getInlinePicturePlan(key: string, list: () => Promise<InlineAttachmentRef[]>): Promise<PicturePlan> {
  const cached = listings.get(key);
  if (cached && Date.now() < cached.expires) {
    listings.delete(key);
    listings.set(key, cached);
    return cached.plan;
  }
  forget(key);
  const entry = { expires: Date.now() + LIST_TTL, bytes: 0, plan: list().then(planInlinePictures) };
  listings.set(key, entry);
  while (listings.size > MAX_LISTS) forget(listings.keys().next().value!);
  void entry.plan.then((plan) => {
    if (listings.get(key) !== entry) return;
    for (const [id, picture] of plan) {
      entry.bytes += 256 + id.length * 2;
      if (typeof picture !== "string") {
        const { attachment } = picture;
        entry.bytes += 2 * (attachment.filename.length + attachment.id.length + (attachment.embeddedData?.length ?? 0));
      }
    }
    listingBytes += entry.bytes;
    while (listingBytes > MAX_LIST_CACHE_BYTES) forget(listings.keys().next().value!);
  }, () => {
    if (listings.get(key) === entry) forget(key);
  });
  return entry.plan;
}
