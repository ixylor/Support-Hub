import type { ReplyRecipients } from "./recipients";

export class ReplyPreparationError extends Error {}
export class ReplyDraftUnconfirmedError extends Error {}

export interface OutboundMessage extends ReplyRecipients {
  onReadyToSend?: (draft: SentMessage) => Promise<void>;
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  initialWebReply?: boolean;
  // Provider-native conversation id.
  threadId?: string | null;
  // The Message-ID of the message being replied to, or null for a new thread.
  inReplyTo: string | null;
  // The full References chain, oldest first.
  references: string[];
}

export interface SentMessage {
  delivery: "sent" | "drafted";
  messageIdHeader: string | null;
  // Provider id used for local message deduplication and audit records.
  providerMessageId: string;
  providerThreadId?: string;
}

export interface MailTransport {
  send(message: OutboundMessage): Promise<SentMessage>;
  // Proves the configuration works before a customer ticket depends on it.
  // Every transport must implement it — the settings page calls it directly.
  verify(): Promise<void>;
}
