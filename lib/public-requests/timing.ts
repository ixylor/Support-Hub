import { createHmac, timingSafeEqual } from "node:crypto";

function sign(timestamp: string): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required for the support form.");
  return createHmac("sha256", secret).update("support-request:" + timestamp).digest();
}

export function createRequestToken(now = Date.now()): string {
  const timestamp = String(now);
  return timestamp + "." + sign(timestamp).toString("hex");
}

export function checkRequestToken(token: unknown, now = Date.now()): "valid" | "early" | "invalid" {
  const parts = typeof token === "string" && /^(\d{13})\.([a-f0-9]{64})$/.exec(token);
  if (!parts || !timingSafeEqual(Buffer.from(parts[2], "hex"), sign(parts[1]))) return "invalid";
  const age = now - Number(parts[1]);
  if (age < 0 || age > 2 * 60 * 60 * 1000) return "invalid";
  return age < 3000 ? "early" : "valid";
}
