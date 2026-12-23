"use client";

import { useEffect, useRef, useState } from "react";
import type { PictureResult } from "@/lib/mail/email-html";
import { MAX_PICTURE_BYTES, RASTER_IMAGE_TYPES } from "@/lib/mail/inline-picture";

type LoadedPicture = Extract<PictureResult, { kind: "ready" }>;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 128;
const cache = new Map<string, LoadedPicture>();
let cacheBytes = 0;

function remembered(key: string) {
  const picture = cache.get(key);
  if (picture) {
    cache.delete(key);
    cache.set(key, picture);
  }
  return picture;
}

function remember(key: string, picture: LoadedPicture) {
  cacheBytes += 2 * (picture.dataUrl.length - (cache.get(key)?.dataUrl.length ?? 0));
  cache.delete(key);
  cache.set(key, picture);
  while (cacheBytes > MAX_CACHE_BYTES || cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value!;
    cacheBytes -= cache.get(oldest)!.dataUrl.length * 2;
    cache.delete(oldest);
  }
}

const pending: (() => void)[] = [];
let running = 0;

function runNext() {
  while (running < 3 && pending.length > 0) pending.shift()!();
}

function queuePicture(load: () => Promise<PictureResult>, signal: AbortSignal): Promise<PictureResult> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      const position = pending.indexOf(start);
      if (position !== -1) pending.splice(position, 1);
      reject(signal.reason);
    };
    const start = () => {
      signal.removeEventListener("abort", abort);
      running++;
      void load().then(resolve, reject).finally(() => {
        running--;
        runNext();
      });
    };
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, { once: true });
    pending.push(start);
    runNext();
  });
}

function pictureDataUrl(blob: Blob, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal.addEventListener("abort", abort, { once: true });
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(signal.reason);
    reader.onloadend = () => signal.removeEventListener("abort", abort);
    reader.readAsDataURL(blob);
  });
}

export async function attachmentFailure(response: Response, fallback: string): Promise<string> {
  const json = await response.json().catch(() => null) as { error?: unknown } | null;
  return typeof json?.error === "string" ? json.error : fallback;
}

async function loadPicture(messageId: string, id: string, signal: AbortSignal, reload: boolean): Promise<PictureResult> {
  const query = new URLSearchParams({ cid: id });
  const response = await fetch(`/api/messages/${encodeURIComponent(messageId)}/inline-picture?${query}`, {
    credentials: "same-origin", signal, cache: reload ? "reload" : "default",
  });
  if (!response.ok) return { kind: "failed", reason: await attachmentFailure(response, "Picture unavailable.") };
  const type = response.headers.get("Content-Type") ?? "";
  if (!RASTER_IMAGE_TYPES.has(type)) return { kind: "failed", reason: "Picture format is unsupported." };
  const blob = await response.blob();
  if (blob.size > MAX_PICTURE_BYTES) return { kind: "failed", reason: "Picture is too large." };
  const dataUrl = await pictureDataUrl(blob, signal);
  const image = new Image();
  const cancelDecode = () => image.removeAttribute("src");
  signal.addEventListener("abort", cancelDecode, { once: true });
  try {
    signal.throwIfAborted();
    image.src = dataUrl;
    await image.decode();
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", cancelDecode);
  }
  const attachmentIds = response.headers.get("X-Picture-Attachment-Ids")?.split(",").filter(Boolean) ?? [];
  return { kind: "ready", dataUrl, attachmentIds };
}

export function useInlinePictures(messageId: string, requested: ReadonlySet<string>) {
  const [pictures, setPictures] = useState(new Map<string, PictureResult>());
  const requests = useRef(new Map<string, AbortController>());
  const retries = useRef(new Set<string>());

  useEffect(() => {
    const active = requests.current;
    return () => {
      for (const request of active.values()) request.abort();
      active.clear();
    };
  }, []);

  useEffect(() => {
    const active = requests.current;
    for (const [id, request] of active) {
      if (requested.has(id)) continue;
      request.abort();
      active.delete(id);
    }
    for (const id of requested) {
      if (pictures.has(id) || active.has(id)) continue;
      const key = JSON.stringify([messageId, id]);
      const request = new AbortController();
      active.set(id, request);
      const { signal } = request;
      const reload = retries.current.delete(id);
      const cached = reload ? undefined : remembered(key);
      const outcome = cached ? Promise.resolve(cached) : queuePicture(() => loadPicture(messageId, id, signal, reload), signal);
      void outcome.catch((): PictureResult => ({ kind: "failed", reason: "The picture could not be displayed." }))
        .then((picture) => {
          if (signal.aborted) return;
          active.delete(id);
          if (picture.kind === "ready" && !cached) remember(key, picture);
          setPictures((previous) => new Map(previous).set(id, picture));
        });
    }
  }, [messageId, pictures, requested]);

  return {
    pictures,
    retry: (id: string) => {
      retries.current.add(id);
      setPictures((previous) => {
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
    },
  };
}
