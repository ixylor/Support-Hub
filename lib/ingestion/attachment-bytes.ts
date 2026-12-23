export class AttachmentTooLargeError extends Error {}

export async function readAttachmentBytes(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) > limit) throw new AttachmentTooLargeError();
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) throw new AttachmentTooLargeError();
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
