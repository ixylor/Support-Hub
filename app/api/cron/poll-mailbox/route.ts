import { createHash, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { withMailboxPollLock } from "@/lib/ingestion/poll-lock";
import { pollAllMailboxes } from "@/lib/ingestion/poll-mailbox";
import { drainQueues } from "@/lib/jobs/drain";

export const maxDuration = 300;

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function POST(request: Request) {
  const provided = request.headers.get("x-cron-secret");
  const secret = process.env.CRON_SECRET;
  if (!secret || !provided || !timingSafeEqual(digest(provided), digest(secret))) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }

  after(async () => {
    try {
      const deadlineMs = Date.now() + 260_000;
      const result = await withMailboxPollLock(async () => {
        const mailboxes = await pollAllMailboxes(AbortSignal.timeout(180_000));
        const jobs = await drainQueues({ deadlineMs, supervise: true });
        return {
          checked: mailboxes.length,
          ingested: mailboxes.reduce((total, mailbox) => total + mailbox.ingested, 0),
          errors: mailboxes.filter((mailbox) => mailbox.error).length,
          jobs,
        };
      });
      if (!("skipped" in result)) console.info("Mailbox cron completed", JSON.stringify(result));
    } catch (error) {
      console.error("Mailbox cron failed", error instanceof Error ? error.message : String(error));
    }
  });
  return Response.json({ accepted: true }, { status: 202 });
}
