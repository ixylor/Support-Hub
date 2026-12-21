import "dotenv/config";
import { withMailboxPollLock } from "@/lib/ingestion/poll-lock";
import { pollAllMailboxes } from "@/lib/ingestion/poll-mailbox";
import { getBoss, stopBoss } from "./boss";
import { registerHandlers } from "./handlers";

async function main(): Promise<void> {
  const boss = await getBoss();
  await registerHandlers(boss);

  let pendingPoll: Promise<void> | undefined;
  function poll(): void {
    if (pendingPoll) return;
    pendingPoll = withMailboxPollLock(() => pollAllMailboxes(AbortSignal.timeout(180_000)))
      .then((result) => {
        if (!Array.isArray(result)) return;
        for (const mailbox of result) {
          console.log(`Mailbox ${mailbox.mailboxAddress} ingested ${mailbox.ingested} message(s).`, mailbox.error ?? "");
        }
      })
      .catch((error) => console.error("Mailbox poll failed:", error))
      .finally(() => { pendingPoll = undefined; });
  }

  poll();
  const timer = setInterval(poll, 60_000);
  console.log("Worker started.");

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      clearInterval(timer);
      void Promise.resolve(pendingPoll)
        .then(stopBoss)
        .then(() => process.exit(0))
        .catch((error) => {
          console.error("Error while stopping worker:", error);
          process.exit(1);
        });
    });
  }
}

main().catch((error) => {
  console.error("Worker failed to start:", error);
  process.exit(1);
});
