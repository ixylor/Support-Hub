import { describe, expect, it, vi } from "vitest";
import type { InlineAttachmentRef } from "@/lib/ingestion/provider";
import { AttachmentTooLargeError, readAttachmentBytes } from "@/lib/ingestion/attachment-bytes";
import { emailPictureIds, renderEmailPictures, splitEmailHtml, type PictureResult } from "./email-html";
import {
  MAX_MESSAGE_PICTURE_BYTES, MAX_MESSAGE_PICTURES, MAX_PICTURE_BYTES,
  normalizeContentId, rasterImageType,
} from "./inline-picture";
import { getInlinePicturePlan, planInlinePictures } from "./inline-picture-plan";

function attachment(contentId: string, sizeBytes = 128): InlineAttachmentRef {
  return { id: contentId, contentId, filename: "image.png", contentType: "image/png", sizeBytes };
}

describe("content IDs", () => {
  it.each(["<Photo@EXAMPLE.TEST>", "%3cPHOTO%40Example.Test%3E", "  photo@example.test "])("matches %s", (value) => {
    expect(normalizeContentId(value)).toBe("photo@example.test");
  });

  it.each(["%00picture", "%0Apicture", "picture%0d%0aHeader", "%3Cimg%20src=x%3E", "%22onclick", "%253Cx%253E", "<open", "%broken", "x".repeat(256)])(
    "rejects an invalid ID %s", (value) => expect(normalizeContentId(value)).toBeNull(),
  );

  it("uses the first supported attachment for duplicate IDs and resolves same-name files by content ID", () => {
    const first = attachment("<ONE>");
    const second = attachment("<other>");
    const unsupported = { ...attachment("one"), contentType: "image/svg+xml" };
    const plan = planInlinePictures([unsupported, first, second, attachment("%6fne")]);
    expect(plan.get("one")).toEqual({ attachment: first, maxBytes: MAX_PICTURE_BYTES });
    expect(plan.get("other")).toEqual({ attachment: second, maxBytes: MAX_PICTURE_BYTES });
    expect(plan.has("image.png")).toBe(false);
  });

  it("shares an in-flight list across requests and retries rejected listings", async () => {
    const list = vi.fn().mockResolvedValueOnce([attachment("one")]).mockRejectedValueOnce(new Error("Unavailable"))
      .mockResolvedValueOnce([attachment("two")]);
    const first = getInlinePicturePlan("shared test", list);
    expect(getInlinePicturePlan("shared test", list)).toBe(first);
    await expect(first).resolves.toHaveProperty("size", 1);
    expect(list).toHaveBeenCalledTimes(1);
    await expect(getInlinePicturePlan("retry test", list)).rejects.toThrow("Unavailable");
    expect((await getInlinePicturePlan("retry test", list)).has("two")).toBe(true);
  });
});

describe("raster validation and limits", () => {
  it.each([
    ["image/png", Buffer.from("89504e470d0a1a0a", "hex")],
    ["image/jpeg", Buffer.from("ffd8ff", "hex")],
    ["image/gif", Buffer.from("GIF89a")],
    ["image/webp", Buffer.from("RIFF0000WEBPVP8X")],
    ["image/avif", Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypmif1    avif")])],
    [null, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")],
    [null, Buffer.from("GIF98a")],
    [null, Buffer.from("RIFF0000WEBPXXXX")],
    [null, Buffer.from("....ftypavif")],
  ])("recognizes %s from its signature", (mime, bytes) => {
    expect(rasterImageType(bytes)).toBe(mime);
  });

  it("uses the reported sizes for the total and caps the attachment count", () => {
    const files = Array.from({ length: 6 }, (_, i) => attachment(String(i), MAX_PICTURE_BYTES));
    const plan = planInlinePictures([...files, attachment("too-big", MAX_MESSAGE_PICTURE_BYTES + 1)]);
    expect(plan.get("too-big")).toBe("oversize");
    expect(plan.get("4")).toBe("oversize");
    const abovePictureLimit = attachment("approximate", MAX_PICTURE_BYTES + 1);
    expect(planInlinePictures([abovePictureLimit]).get("approximate"))
      .toEqual({ attachment: abovePictureLimit, maxBytes: MAX_PICTURE_BYTES });
    const many = planInlinePictures(Array.from({ length: MAX_MESSAGE_PICTURES + 1 }, (_, i) => attachment(String(i).padStart(2, "0"))));
    expect([...many.values()].filter((entry) => typeof entry !== "string")).toHaveLength(MAX_MESSAGE_PICTURES);
    expect(planInlinePictures([{ ...attachment("svg"), contentType: "image/svg+xml" }]).get("svg")).toBe("unsupported");
  });

  it("allows a download to be larger than the reported size", async () => {
    const file = attachment("one", 7);
    const picture = planInlinePictures([file]).get("one");
    if (!picture || typeof picture === "string") throw new Error("Expected a downloadable picture");
    const bytes = Buffer.from("89504e470d0a1a0a", "hex");
    await expect(readAttachmentBytes(new Response(new Uint8Array(bytes)), picture.maxBytes)).resolves.toEqual(bytes);
  });

  it("rejects actual streamed bytes above the allotted size", async () => {
    await expect(readAttachmentBytes(new Response("123"), 3)).resolves.toEqual(Buffer.from("123"));
    await expect(readAttachmentBytes(new Response("1234"), 3)).rejects.toBeInstanceOf(AttachmentTooLargeError);
  });
});

describe("pictures in sanitized email markup", () => {
  it("rewrites only cid image sources and reads main and quoted IDs separately", () => {
    const dataUrl = "data:image/png;base64,AAAA";
    const { visible, quoted } = splitEmailHtml(
      '<img src="CiD:%3CONE%40test%3E"><img src="https://example.test/image.png">' +
      '<img src="data:image/gif;base64,AAAA"><p>cid:one@test</p>' +
      '<a href="cid:one@test">Link</a><blockquote><img src="cid:quoted"></blockquote>', document,
    );
    expect(emailPictureIds(visible, document)).toEqual(["one@test"]);
    expect(emailPictureIds(quoted!, document)).toEqual(["quoted"]);
    const picture: PictureResult = { kind: "ready", dataUrl, attachmentIds: [] };
    const result = renderEmailPictures(visible, document, new Map([["one@test", picture]]), new Set(["one@test"]));
    expect(result.markup).toContain(`src="${dataUrl}"`);
    expect(result.markup).toContain('src="https://example.test/image.png"');
    expect(result.markup).toContain('src="data:image/gif;base64,AAAA"');
    expect(result.markup).toContain("<p>cid:one@test</p>");
    expect(result.actions).toEqual([{ slot: 0, kind: "open", id: "one@test", label: "Email picture" }]);
  });

  it("reserves dimensions while loading and exposes failure text and retry", () => {
    const markup = '<img src="cid:one" width="320" height="160" alt="A &lt;photo&gt;"><img src="cid:two">';
    const requested = new Set(["one", "two"]);
    const loading = renderEmailPictures(markup, document, new Map(), requested);
    expect(loading.markup).toContain("width: 320px; height: auto; aspect-ratio: 320 / 160");
    expect(loading.markup).toContain('aria-label="Loading picture"');
    expect(loading.actions).toEqual([]);
    const failed = new Map<string, PictureResult>([
      ["one", { kind: "failed", reason: "Mailbox disconnected." }],
      ["two", { kind: "failed", reason: "Unsupported." }],
    ]);
    const result = renderEmailPictures(markup, document, failed, requested);
    expect(result.markup).toContain("A &lt;photo&gt;");
    expect(result.markup).toContain("Picture unavailable");
    expect(result.markup).toContain("Try again");
    expect(result.markup).toContain('title="Mailbox disconnected."');
    expect(result.actions.map(({ kind }) => kind)).toEqual(["retry", "retry"]);
  });

  it("does not put hostile IDs into URLs or controls", () => {
    const { visible } = splitEmailHtml('<img src="cid:%22%3E%3Cscript%3E" alt="Photo"><img src="cid:%0Aevil">', document);
    expect(emailPictureIds(visible, document)).toEqual([]);
    const result = renderEmailPictures(visible, document, new Map(), new Set());
    expect(result.actions).toEqual([]);
    expect(result.markup).not.toMatch(/cid:|script|src=/);
  });
});
