export const RASTER_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
export const MAX_PICTURE_BYTES = 4 * 1024 * 1024;
export const MAX_MESSAGE_PICTURE_BYTES = 16 * 1024 * 1024;
export const MAX_MESSAGE_PICTURES = 24;

export function normalizeContentId(value: string): string | null {
  if (value.length > 1024) return null;
  try {
    const id = decodeURIComponent(value.trim()).replace(/^<([^<>]+)>$/, "$1");
    return id.length <= 255 && /^[\x21-\x7e]+$/.test(id) && !/[<>"\\%]/.test(id)
      ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function mediaType(value: string | null | undefined): string {
  return (value ?? "").split(";", 1)[0].trim().toLowerCase();
}

export function rasterImageType(bytes: Uint8Array): string | null {
  const startsWith = (...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (startsWith(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(ascii(0, 6))) return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP" && ["VP8 ", "VP8L", "VP8X"].includes(ascii(12, 16))) return "image/webp";
  if (bytes.length >= 16 && ascii(4, 8) === "ftyp") {
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    if (size >= 16 && size <= bytes.length && size % 4 === 0) {
      const isAvif = (offset: number) => ["avif", "avis"].includes(ascii(offset, offset + 4));
      if (isAvif(8)) return "image/avif";
      for (let offset = 16; offset < Math.min(size, 256); offset += 4) {
        if (isAvif(offset)) return "image/avif";
      }
    }
  }
  return null;
}
