import type { MailTransport } from "../transport";
import { getActiveConnectionForMailbox, getMailboxConnection } from "@/lib/mailbox/connection";
import { createGoogleWorkspaceTransport } from "./google-workspace";
import { createMicrosoftGraphTransport } from "./microsoft-graph";

export async function getMailTransport(mailboxConnectionId: string): Promise<MailTransport> {
  const connection = await getMailboxConnection(mailboxConnectionId);
  const mailbox = connection && await getActiveConnectionForMailbox(connection);
  if (!mailbox) {
    throw new Error("The mailbox that received this ticket is disconnected.");
  }
  return mailbox.provider === "google"
    ? createGoogleWorkspaceTransport(mailbox)
    : createMicrosoftGraphTransport(mailbox);
}
