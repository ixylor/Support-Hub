import type { MessageRecipients } from "@/lib/mail/recipients";

export interface AttachmentRef {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes?: number;
}

export interface InlineAttachmentRef extends AttachmentRef {
  contentId: string;
  embeddedData?: string;
}

export interface AttachmentDownloadOptions {
  maxBytes: number;
  signal?: AbortSignal;
}

export interface ProviderMessage {
  providerMessageId: string;
  providerThreadId: string;
  senderEmail: string;
  recipients?: MessageRecipients;
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  sentAt: Date;
  syncCursor?: string;
  attachments: AttachmentRef[];
  // RFC headers are needed when support sends a reply. Provider ids identify
  // the message to an API, but they do not create an email thread.
  messageIdHeader?: string | null;
  inReplyToHeader?: string | null;
  referencesHeader?: string | null;
}

export interface FetchMessagesResult {
  messages: ProviderMessage[];
  nextCursor: string;
}

export interface OAuthTokens {
  refreshToken: string;
  mailboxAddress: string;
}

export interface MailProvider {
  getNewMessages(
    accessToken: string, cursor: string | null, mailboxAddress: string, signal?: AbortSignal
  ): Promise<FetchMessagesResult>;
  getRecipients(accessToken: string, providerMessageId: string, mailboxAddress: string, signal?: AbortSignal): Promise<MessageRecipients>;
  listAttachments?(accessToken: string, providerMessageId: string, mailboxAddress: string): Promise<AttachmentRef[]>;
  listInlineAttachments(accessToken: string, providerMessageId: string, mailboxAddress: string): Promise<InlineAttachmentRef[]>;
  downloadAttachment(
    accessToken: string,
    providerMessageId: string,
    attachment: AttachmentRef,
    mailboxAddress: string,
    options?: AttachmentDownloadOptions
  ): Promise<Buffer>;
}

export interface DelegatedMailProvider extends MailProvider {
  getAuthorizationUrl(clientId: string, redirectUri: string, state: string): string;
  exchangeCodeForTokens(
    clientId: string,
    clientSecret: string,
    code: string,
    redirectUri: string
  ): Promise<OAuthTokens>;
  refreshAccessToken(clientId: string, clientSecret: string, refreshToken: string): Promise<string>;
}
