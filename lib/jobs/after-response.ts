import { after } from "next/server";
import { drainQueues } from "./drain";

export function drainAfterResponse(): void {
  after(async () => {
    try {
      await drainQueues({ deadlineMs: Date.now() + 30_000 });
    } catch (error) {
      console.error("Unable to drain background jobs:", error);
    }
  });
}
