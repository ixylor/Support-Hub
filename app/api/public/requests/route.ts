import { randomInt } from "node:crypto";
import { createPublicRequest, requestIpHash } from "@/lib/public-requests/create";
import { REQUEST_UNAVAILABLE } from "@/lib/public-requests/fields";
import { checkRequestToken } from "@/lib/public-requests/timing";
import { validateRequest } from "@/lib/public-requests/validation";
import { ticketReference } from "@/lib/tickets/reference";

const MAX_BODY_BYTES = 48 * 1024;

async function readInput(request: Request): Promise<Record<string, unknown> | null> {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") return null;
  if (!request.body || Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let json = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) return null;
      json += decoder.decode(value, { stream: true });
    }
    const input: unknown = JSON.parse(json + decoder.decode());
    return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function accepted(number: number) {
  return Response.json({ ok: true, reference: ticketReference(number) }, { status: 201 });
}

export async function POST(request: Request) {
  const input = await readInput(request);
  if (!input) return Response.json({ error: "Submit a valid support request." }, { status: 400 });
  if (input.website) return accepted(randomInt(1001, 10_000));

  try {
    const timing = checkRequestToken(input.token);
    if (timing !== "valid") {
      return Response.json({
        error: timing === "early" ? "Wait a moment and submit again." : "This form has expired. Reload the page and try again.",
      }, { status: 400 });
    }
    const result = validateRequest(input);
    if (!result.ok) {
      return Response.json({ error: "Check the highlighted fields.", fields: result.errors }, { status: 400 });
    }
    const submission = await createPublicRequest(result.request, requestIpHash(request.headers));
    if (submission.status === "unavailable") return Response.json({ error: REQUEST_UNAVAILABLE }, { status: 503 });
    if (submission.status === "limited") {
      return Response.json({ error: "Too many requests. Try again later or email support@imeld.ai." }, { status: 429 });
    }
    return accepted(submission.number);
  } catch {
    console.error("Could not create a public support request.");
    return Response.json({ error: "We couldn't submit your issue. Try again or email support@imeld.ai." }, { status: 500 });
  }
}
