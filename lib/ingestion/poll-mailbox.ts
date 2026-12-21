import { getAccessToken } from "@/lib/mailbox/access-token";
import { listMailboxConnections, recordPollResult, updateSyncCursor, type MailboxConnection } from "@/lib/mailbox/connection";
import { getMailProvider } from "@/lib/ingestion/providers";
import { ingestMessage } from "@/lib/ingestion/ingest-message";
import { syncOutlookSent } from "@/lib/ingestion/sync-outlook-sent";

export interface MailboxPollResult {
  id: string;
  mailboxAddress: string;
  ingested: number;
  error: string | null;
}

export async function pollMailboxOnce(connection: MailboxConnection, signal?: AbortSignal): Promise<MailboxPollResult> {
  let ingested = 0;
  let pollError: unknown = null;
  let accessToken: string | undefined;
  try {
    const provider = getMailProvider(connection.provider);
    accessToken = await getAccessToken(connection);
    const { messages, nextCursor } = await provider.getNewMessages(
      accessToken, connection.syncCursor, connection.mailboxAddress, signal
    );
    let consecutiveSuccessEnd = -1;
    for (const [index, message] of messages.entries()) {
      if (signal?.aborted) {
        pollError ??= signal.reason;
        break;
      }
      try {
        if (await ingestMessage(connection.id, message)) ingested += 1;
        if (consecutiveSuccessEnd === index - 1) consecutiveSuccessEnd = index;
      } catch (error) {
        pollError ??= new Error(`Failed to ingest message ${message.providerMessageId}.`);
        console.error(`Failed to ingest message ${message.providerMessageId}:`, error);
      }
    }

    // Retries refetch everything after the first failure, including deduplicated successes.
    if (consecutiveSuccessEnd === messages.length - 1) {
      if (nextCursor !== connection.syncCursor) await updateSyncCursor(connection.id, nextCursor);
    } else if (consecutiveSuccessEnd >= 0) {
      const message = messages[consecutiveSuccessEnd];
      await updateSyncCursor(connection.id, message.syncCursor ?? message.sentAt.toISOString());
    }
  } catch (error) {
    pollError = error;
  }

  if (connection.provider === "microsoft" && accessToken && !signal?.aborted) {
    try {
      await syncOutlookSent(connection, accessToken, signal);
    } catch (error) {
      pollError ??= error;
    }
  }

  const message = pollError == null ? null : pollError instanceof Error ? pollError.message : String(pollError);
  const result = { id: connection.id, mailboxAddress: connection.mailboxAddress, ingested, error: message };
  try {
    await recordPollResult(connection.id, { error: pollError });
  } catch (error) {
    console.error(`Failed to record poll result for mailbox ${connection.id}:`, error);
    result.error = [message, "Unable to record the mailbox poll result."].filter(Boolean).join(" ");
  }
  return result;
}

export async function pollAllMailboxes(signal?: AbortSignal): Promise<MailboxPollResult[]> {
  const active = await listMailboxConnections("active");
  return Promise.all(active.map((connection) => pollMailboxOnce(connection, signal)));
}
