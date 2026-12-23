import { isEmailAddress, type MailAddress, type MessageRecipients } from "@/lib/mail/recipients";
import { decodeHtmlEntities, htmlToText, normalizeMailText } from "@/lib/mail/html-to-text";
import { MailboxAccessError, MailboxRequestError } from "@/lib/mailbox/errors";
import type { AttachmentDownloadOptions, AttachmentRef, DelegatedMailProvider, InlineAttachmentRef, OAuthTokens, ProviderMessage } from "../provider";
import { AttachmentTooLargeError, readAttachmentBytes } from "../attachment-bytes";

const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const SCOPE = "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send";

function getAuthorizationUrl(clientId: string, redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

async function exchangeCodeForTokens(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string
): Promise<OAuthTokens> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  if (!response.ok) {
    throw new Error(`Google token exchange failed: ${response.status}`);
  }
  const { refresh_token, access_token } = (await response.json()) as {
    refresh_token: string;
    access_token: string;
  };

  const profileResponse = await fetch(`${GMAIL_BASE}/profile`, {
    headers: { Authorization: `Bearer ${access_token}` },
  });
  if (!profileResponse.ok) {
    throw new Error(`Google profile lookup failed: ${profileResponse.status}`);
  }
  const profile = (await profileResponse.json()) as { emailAddress: string };

  return { refreshToken: refresh_token, mailboxAddress: profile.emailAddress };
}

async function refreshAccessToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string
): Promise<string> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    const message = `Google token refresh failed: ${response.status}`;
    if (["invalid_grant", "invalid_client", "unauthorized_client"].includes(body?.error ?? "")) {
      throw new MailboxAccessError(message);
    }
    throw new MailboxRequestError(message, response.status);
  }
  const { access_token } = (await response.json()) as { access_token: string };
  return access_token;
}

interface GmailPart {
  partId?: string;
  mimeType: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { data?: string; attachmentId?: string; size?: number };
  parts?: GmailPart[];
}

function findBodyPart(parts: GmailPart[], mimeType: string): GmailPart | null {
  for (const part of parts) {
    if (part.mimeType === mimeType && !part.filename && (part.body?.data || part.body?.attachmentId)) {
      return part;
    }
    if (part.parts) {
      const nested = findBodyPart(part.parts, mimeType);
      if (nested) return nested;
    }
  }
  return null;
}

function collectAttachments(parts: GmailPart[]): AttachmentRef[] {
  const attachments: AttachmentRef[] = [];
  for (const part of parts) {
    if (part.filename && part.body?.attachmentId) {
      attachments.push({
        id: part.body.attachmentId,
        filename: part.filename,
        contentType: part.mimeType,
        sizeBytes: part.body.size,
      });
    }
    if (part.parts) {
      attachments.push(...collectAttachments(part.parts));
    }
  }
  return attachments;
}

function headerValue(headers: Array<{ name: string; value: string }>, name: string): string {
  return headers.find((header) => header.name.toLowerCase() === name.toLowerCase())?.value ?? "";
}

function readAddresses(value: string): MailAddress[] {
  // Split only at address separators outside quoted display names and comments.
  const entries = value.match(/(?:\"(?:\\.|[^\"\\])*\"|\([^)]*\)|<[^>]*>|[^\",;(<])+|[^,;]/g) ?? [];
  return entries.flatMap((entry) => {
    const angle = entry.match(/^(.*?)<([^<>]+)>/);
    const address = (angle?.[2] ?? entry.replace(/\([^)]*\)/g, "").split(":").at(-1) ?? "").trim();
    if (!isEmailAddress(address)) return [];
    const name = angle?.[1].split(/:(?=(?:[^\"]*\"[^\"]*\")*[^\"]*$)/).at(-1)?.trim()
      .replace(/^\"|\"$/g, "").replace(/\\([\"\\])/g, "$1");
    return [{ address, ...(name && { name }) }];
  });
}

function messageRecipients(headers: Array<{ name: string; value: string }>): MessageRecipients {
  const list = (name: string) => headers.filter((header) => header.name.toLowerCase() === name)
    .flatMap((header) => readAddresses(header.value));
  return { from: list("from")[0] ?? null, replyTo: list("reply-to"), to: list("to"), cc: list("cc") };
}

async function getRecipients(token: string, id: string, _mailbox: string, signal = AbortSignal.timeout(15_000)) {
  const query = new URLSearchParams({ format: "metadata" });
  for (const name of ["From", "Reply-To", "To", "Cc"]) query.append("metadataHeaders", name);
  const response = await fetch(GMAIL_BASE + "/messages/" + encodeURIComponent(id) + "?" + query, {
    headers: { Authorization: "Bearer " + token }, signal,
  });
  if (!response.ok) throw await gmailPollError(response, "read recipients");
  const data = await response.json() as { payload?: GmailPart };
  return messageRecipients(data.payload?.headers ?? []);
}

async function gmailPollError(response: Response, operation: string): Promise<Error> {
  const message = `Gmail ${operation} failed: ${response.status}`;
  if (response.status === 403) {
    const body = await response.json().catch(() => null) as {
      error?: { errors?: Array<{ reason?: string }> };
    } | null;
    const reasons = body?.error?.errors;
    const quota = Array.isArray(reasons) && reasons.find(({ reason }) =>
      ["dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"].includes(reason ?? "")
    );
    if (quota) return new Error(`${message} (${quota.reason})`);
  }
  return new MailboxRequestError(message, response.status);
}

async function readBodyPart(
  part: GmailPart | null, accessToken: string, messageId: string, signal?: AbortSignal
): Promise<string | null> {
  if (part?.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf8");
  if (!part?.body?.attachmentId) return null;

  const path = `messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(part.body.attachmentId)}`;
  const response = await fetch(`${GMAIL_BASE}/${path}`, { headers: { Authorization: `Bearer ${accessToken}` }, signal });
  if (!response.ok) throw await gmailPollError(response, "message body fetch");
  const { data } = await response.json() as { data: string };
  return Buffer.from(data, "base64url").toString("utf8");
}

async function fetchFullMessage(accessToken: string, id: string, signal?: AbortSignal): Promise<ProviderMessage> {
  const response = await fetch(`${GMAIL_BASE}/messages/${encodeURIComponent(id)}?format=full`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal,
  });
  if (!response.ok) {
    throw await gmailPollError(response, "message fetch");
  }
  const data = (await response.json()) as {
    id: string;
    threadId: string;
    internalDate: string;
    snippet: string;
    payload: GmailPart & { headers: Array<{ name: string; value: string }> };
  };

  const parts = data.payload.parts ?? [];
  const textPart = findBodyPart([data.payload], "text/plain");
  const htmlPart = findBodyPart([data.payload], "text/html");
  const [text, bodyHtml] = await Promise.all([
    readBodyPart(textPart, accessToken, data.id, signal),
    readBodyPart(htmlPart, accessToken, data.id, signal),
  ]);
  const bodyText = text !== null ? normalizeMailText(text)
    : bodyHtml ? htmlToText(bodyHtml) : decodeHtmlEntities(data.snippet ?? "");

  const recipients = messageRecipients(data.payload.headers);
  return {
    providerMessageId: data.id,
    providerThreadId: data.threadId,
    senderEmail: recipients.from?.address ?? "",
    recipients,
    subject: headerValue(data.payload.headers, "Subject"),
    bodyText,
    bodyHtml,
    sentAt: new Date(Number(data.internalDate)),
    attachments: collectAttachments(parts),
    messageIdHeader: headerValue(data.payload.headers, "Message-ID") || null,
    inReplyToHeader: headerValue(data.payload.headers, "In-Reply-To") || null,
    referencesHeader: headerValue(data.payload.headers, "References") || null,
  };
}

// `connectMailbox` stores a cursor at connection time, so `getNewMessages` should
// only ever see a real timestamp in normal operation - there is no backfill of mail
// that predates the connection. A null cursor is kept only as a defensive fallback
// for a row created before that change existed. Treat it as "now": Gmail's `after:`
// filter takes whole-day epoch seconds and treats `after:0` as matching nothing
// (confirmed against a live mailbox), so falling back to epoch there would silently
// drop the first sync forever. Falling back to "now" instead means no historical
// backfill, matching the intended behaviour.
async function getNewMessages(accessToken: string, cursor: string | null, _mailboxAddress?: string, signal?: AbortSignal) {
  const afterSeconds = Math.floor(new Date(cursor ?? new Date()).getTime() / 1000);
  const query = encodeURIComponent(`in:inbox after:${afterSeconds}`);
  const response = await fetch(`${GMAIL_BASE}/messages?q=${query}&maxResults=50`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal,
  });
  if (!response.ok) {
    throw await gmailPollError(response, "message list");
  }
  const data = (await response.json()) as { messages?: Array<{ id: string }> };

  const messages: ProviderMessage[] = [];
  for (const item of data.messages ?? []) {
    messages.push(await fetchFullMessage(accessToken, item.id, signal));
  }

  // Gmail's list endpoint returns newest-first. Sort ascending so this provider
  // matches the ordering contract the caller relies on (Microsoft's provider
  // already returns oldest-first via $orderby=receivedDateTime asc): the cron
  // route advances its cursor past the longest run of consecutive successes
  // from the start of the batch, which only skips exactly what it already
  // ingested when messages arrive in chronological order.
  messages.sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());

  const nextCursor =
    messages.length > 0
      ? messages[messages.length - 1].sentAt.toISOString()
      : (cursor ?? new Date(0).toISOString());

  return { messages, nextCursor };
}

async function downloadAttachment(
  accessToken: string,
  providerMessageId: string,
  attachment: AttachmentRef,
  _mailboxAddress?: string,
  options?: AttachmentDownloadOptions,
): Promise<Buffer> {
  const embeddedData = "embeddedData" in attachment ? attachment.embeddedData : undefined;
  if (typeof embeddedData === "string") {
    if (options && Buffer.byteLength(embeddedData, "base64url") > options.maxBytes) throw new AttachmentTooLargeError();
    return Buffer.from(embeddedData, "base64url");
  }
  const timeout = options && AbortSignal.timeout(15_000);
  const signal = options?.signal && timeout ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetch(
    `${GMAIL_BASE}/messages/${encodeURIComponent(providerMessageId)}/attachments/${encodeURIComponent(attachment.id)}`,
    { headers: { Authorization: `Bearer ${accessToken}` }, signal }
  );
  if (!response.ok) throw await gmailPollError(response, "attachment download");
  const data = (options
    ? JSON.parse((await readAttachmentBytes(response, Math.ceil(options.maxBytes / 3) * 4 + 1024)).toString("utf8"))
    : await response.json()) as { data: string };
  if (options && Buffer.byteLength(data.data, "base64url") > options.maxBytes) throw new AttachmentTooLargeError();
  return Buffer.from(data.data, "base64url");
}

async function attachmentParts(accessToken: string, providerMessageId: string): Promise<GmailPart[]> {
  const response = await fetch(
    `${GMAIL_BASE}/messages/${encodeURIComponent(providerMessageId)}?format=full`,
    { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15_000) }
  );
  if (!response.ok) throw await gmailPollError(response, "message attachment lookup");
  const message = (await response.json()) as { payload?: GmailPart };
  return message.payload ? [message.payload] : [];
}

async function listAttachments(accessToken: string, providerMessageId: string): Promise<AttachmentRef[]> {
  return collectAttachments(await attachmentParts(accessToken, providerMessageId));
}

async function listInlineAttachments(accessToken: string, providerMessageId: string): Promise<InlineAttachmentRef[]> {
  const attachments: InlineAttachmentRef[] = [];
  function collect(parts: GmailPart[]) {
    for (const part of parts) {
      const contentId = headerValue(part.headers ?? [], "Content-ID");
      const body = part.body;
      if (contentId && body && (body.attachmentId || body.data)) {
        attachments.push({ id: body.attachmentId ?? `part:${part.partId ?? ""}`, filename: part.filename || "Picture",
          contentType: part.mimeType, contentId, sizeBytes: body.size,
          embeddedData: body.attachmentId ? undefined : body.data });
      }
      if (part.parts) collect(part.parts);
    }
  }
  collect(await attachmentParts(accessToken, providerMessageId));
  return attachments;
}

export const googleWorkspaceProvider = {
  getRecipients,
  getAuthorizationUrl,
  exchangeCodeForTokens,
  refreshAccessToken,
  getNewMessages,
  listAttachments,
  listInlineAttachments,
  downloadAttachment,
} satisfies DelegatedMailProvider;
