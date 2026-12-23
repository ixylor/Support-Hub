import { MailboxAccessError, MailboxRequestError } from "@/lib/mailbox/errors";
import { htmlToText, normalizeMailText } from "@/lib/mail/html-to-text";
import type { AttachmentDownloadOptions, AttachmentRef, InlineAttachmentRef, MailProvider, ProviderMessage } from "../provider";
import { readAttachmentBytes } from "../attachment-bytes";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
export const MICROSOFT_MESSAGE_LIMIT = 200;
const REQUEST_TIMEOUT_MS = 15_000;
export const IMMUTABLE_ID_PREFER = 'IdType="ImmutableId"';

export interface MicrosoftCredentials {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}

interface ApplicationToken {
  value: string;
  refreshAt: number;
}

let cached: { credentials: MicrosoftCredentials; token: Promise<ApplicationToken> } | undefined;

export function microsoftOAuthUrl(tenantId: string | undefined, endpoint: "authorize" | "token"): string {
  return `https://login.microsoftonline.com/${encodeURIComponent(tenantId || "organizations")}/oauth2/v2.0/${endpoint}`;
}

async function microsoftError(response: Response, operation: string, secret: string) {
  const body = await response.json().catch(() => null) as {
    error?: string | { code?: string; message?: string };
    error_description?: string;
  } | null;
  const code = typeof body?.error === "string" ? body.error : body?.error?.code;
  const detail = [
    code,
    typeof body?.error === "object" ? body.error?.message : body?.error_description,
  ].filter((value): value is string => typeof value === "string").join(typeof body?.error === "object" ? ": " : " ");
  const safeDetail = detail.replaceAll(secret, "[redacted]").replaceAll(encodeURIComponent(secret), "[redacted]");
  const error = new MailboxRequestError(
    `${operation} failed (${response.status})${safeDetail ? `: ${safeDetail}` : ""}`, response.status
  );
  return { code, error };
}

async function requestApplicationToken({ tenantId, clientId, clientSecret }: MicrosoftCredentials): Promise<ApplicationToken> {
  const response = await fetch(microsoftOAuthUrl(tenantId, "token"), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      scope: "https://graph.microsoft.com/.default",
      client_id: clientId,
      client_secret: clientSecret,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) {
    const { code, error } = await microsoftError(response, "Microsoft token request", clientSecret);
    if (error.status === 401 || error.status === 403 ||
        (error.status === 400 && ["invalid_client", "invalid_grant", "invalid_request", "invalid_scope", "unauthorized_client", "invalid_resource"].includes(code ?? ""))) {
      throw new MailboxAccessError(error.message);
    }
    throw error;
  }
  const body = await response.json().catch(() => null) as { access_token?: unknown; expires_in?: unknown } | null;
  const { access_token, expires_in } = body ?? {};
  if (typeof access_token !== "string" || !access_token || typeof expires_in !== "number" ||
      !Number.isFinite(expires_in) || expires_in <= 0) {
    throw new Error("Microsoft returned an invalid application token response.");
  }
  const lifetimeMs = expires_in * 1000;
  return { value: access_token, refreshAt: Date.now() + lifetimeMs - Math.min(300_000, lifetimeMs / 2) };
}

export async function getMicrosoftAccessToken(credentials: MicrosoftCredentials): Promise<string> {
  const previous = cached;
  if (previous && previous.credentials.tenantId === credentials.tenantId &&
      previous.credentials.clientId === credentials.clientId &&
      previous.credentials.clientSecret === credentials.clientSecret) {
    const token = await previous.token;
    if (Date.now() < token.refreshAt) return token.value;
    if (cached !== previous) return getMicrosoftAccessToken(credentials);
  }
  const token = requestApplicationToken(credentials);
  cached = { credentials, token };
  try {
    return (await token).value;
  } catch (error) {
    if (cached?.token === token) cached = undefined;
    throw error;
  }
}

export function graphMailboxUrl(mailboxAddress: string, path: string): string {
  return `${GRAPH_BASE}/users/${encodeURIComponent(mailboxAddress)}${path}`;
}

export async function graphRequest(
  url: string, accessToken: string, operation: string, init?: RequestInit
): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${accessToken}`);
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await fetch(url, {
    ...init,
    headers,
    redirect: "error",
    signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
  });
  if (!response.ok) {
    const { error } = await microsoftError(response, `Microsoft Graph ${operation}`, accessToken);
    throw error;
  }
  return response;
}

export async function verifyMicrosoftMailbox(accessToken: string, mailboxAddress: string): Promise<void> {
  await graphRequest(graphMailboxUrl(mailboxAddress, "/mailFolders/inbox?$select=id"), accessToken, "mailbox check");
}

async function listAttachments(
  accessToken: string, messageId: string, mailboxAddress: string, signal?: AbortSignal
): Promise<AttachmentRef[]> {
  const response = await graphRequest(
    graphMailboxUrl(mailboxAddress, `/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size`),
    accessToken,
    "attachment list",
    { signal, headers: { Prefer: IMMUTABLE_ID_PREFER } }
  );
  const data = await response.json() as {
    value: Array<{ id: string; name: string; contentType: string; size?: number }>;
  };
  return data.value.map((item) => ({
    id: item.id,
    filename: item.name,
    contentType: item.contentType,
    sizeBytes: item.size,
  }));
}

async function listInlineAttachments(accessToken: string, messageId: string, mailboxAddress: string): Promise<InlineAttachmentRef[]> {
  const path = `/messages/${encodeURIComponent(messageId)}/attachments`;
  let url: string | undefined = graphMailboxUrl(mailboxAddress,
    `${path}?$select=id,name,contentType,size,microsoft.graph.fileAttachment/contentId`);
  const pages = new Set<string>();
  const attachments: InlineAttachmentRef[] = [];
  while (url) {
    if (pages.has(url) || new URL(url).origin !== new URL(GRAPH_BASE).origin) {
      throw new Error("Microsoft Graph returned an invalid attachment pagination URL.");
    }
    pages.add(url);
    const response = await graphRequest(url, accessToken, "inline attachment list", {
      headers: { Prefer: IMMUTABLE_ID_PREFER },
    });
    const page = await response.json() as {
      value: Array<{ id: string; name: string; contentType: string; size?: number; contentId?: string }>;
      "@odata.nextLink"?: string;
    };
    for (const item of page.value) {
      if (item.contentId) attachments.push({ id: item.id, filename: item.name,
        contentType: item.contentType, sizeBytes: item.size, contentId: item.contentId });
    }
    url = page["@odata.nextLink"];
  }
  return attachments;
}

type GraphAddress = { emailAddress?: { address?: string; name?: string } };
type GraphRecipients = {
  from?: GraphAddress;
  sender?: GraphAddress;
  replyTo?: GraphAddress[];
  toRecipients?: GraphAddress[];
  ccRecipients?: GraphAddress[];
};

const RECIPIENT_FIELDS = "from,sender,replyTo,toRecipients,ccRecipients";

export function graphRecipients(message: GraphRecipients) {
  function address(person?: GraphAddress) {
    const email = person?.emailAddress;
    return email?.address ? { address: email.address, ...(email.name && { name: email.name }) } : null;
  }
  function list(people?: GraphAddress[]) {
    return (people ?? []).map(address).filter((person) => person !== null);
  }
  return {
    from: address(message.from) ?? address(message.sender),
    replyTo: list(message.replyTo),
    to: list(message.toRecipients),
    cc: list(message.ccRecipients),
  };
}

async function getRecipients(token: string, id: string, mailbox: string, signal?: AbortSignal) {
  const response = await graphRequest(
    graphMailboxUrl(mailbox, "/messages/" + encodeURIComponent(id) + "?$select=" + RECIPIENT_FIELDS),
    token, "read recipients", { headers: { Prefer: IMMUTABLE_ID_PREFER }, signal },
  );
  return graphRecipients(await response.json() as GraphRecipients);
}

interface GraphMessage extends GraphRecipients {
  id: string;
  conversationId: string;
  subject: string;
  body: { content: string; contentType?: string };
  receivedDateTime: string;
  internetMessageHeaders?: Array<{ name: string; value: string }>;
}

interface GraphCursor {
  receivedAt: string;
  processedIds: string[];
}

async function getNewMessages(accessToken: string, cursor: string | null, mailboxAddress: string, signal?: AbortSignal) {
  const checkpoint = cursor?.startsWith("{") ? JSON.parse(cursor) as GraphCursor : null;
  const since = checkpoint?.receivedAt ?? cursor ?? new Date(0).toISOString();
  // Graph can return several messages with the same timestamp, including at a page boundary.
  const filter = encodeURIComponent(`receivedDateTime ${checkpoint ? "ge" : "gt"} ${since}`);
  const seen = new Set(checkpoint?.processedIds);
  const base = graphMailboxUrl(mailboxAddress, "/mailFolders/inbox/messages");
  let url: string | undefined = `${base}?$filter=${filter}&$orderby=receivedDateTime asc&$top=50&$select=id,conversationId,${RECIPIENT_FIELDS},subject,body,receivedDateTime,internetMessageHeaders`;
  const messages: ProviderMessage[] = [];
  const pages = new Set<string>();
  let nextCursor = cursor ?? since;
  let receivedAt = since;
  let processedIds = [...seen];

  while (url && messages.length < MICROSOFT_MESSAGE_LIMIT) {
    if (pages.has(url)) throw new Error("Microsoft Graph repeated a message pagination URL.");
    pages.add(url);
    const response = await graphRequest(url, accessToken, "message list", {
      signal,
      headers: { Prefer: 'outlook.body-content-type="html", ' + IMMUTABLE_ID_PREFER },
    });
    const page = await response.json() as { value: GraphMessage[]; "@odata.nextLink"?: string };
    const items = page.value.filter((item) => !seen.has(item.id)).slice(0, MICROSOFT_MESSAGE_LIMIT - messages.length);
    for (let start = 0; start < items.length; start += 8) {
      const batch = items.slice(start, start + 8);
      const fetched = await Promise.all(batch.map(async (item) => {
        const header = (name: string) =>
          item.internetMessageHeaders?.find((entry) => entry.name.toLowerCase() === name)?.value ?? null;
        return {
          providerMessageId: item.id,
          providerThreadId: item.conversationId,
          recipients: graphRecipients(item),
          senderEmail: item.from?.emailAddress?.address ?? item.sender?.emailAddress?.address ?? "",
          subject: item.subject,
          bodyText: item.body.contentType?.toLowerCase() === "html"
            ? htmlToText(item.body.content)
            : normalizeMailText(item.body.content),
          bodyHtml: item.body.contentType?.toLowerCase() === "html" ? item.body.content : null,
          sentAt: new Date(item.receivedDateTime),
          attachments: await listAttachments(accessToken, item.id, mailboxAddress, signal),
          messageIdHeader: header("message-id"),
          inReplyToHeader: header("in-reply-to"),
          referencesHeader: header("references"),
        };
      }));
      for (const [index, message] of fetched.entries()) {
        const timestamp = batch[index].receivedDateTime;
        if (timestamp !== receivedAt) processedIds = [];
        receivedAt = timestamp;
        processedIds.push(message.providerMessageId);
        seen.add(message.providerMessageId);
        nextCursor = JSON.stringify({ receivedAt, processedIds } satisfies GraphCursor);
        messages.push({ ...message, syncCursor: nextCursor });
      }
    }
    const nextLink: string | undefined = page["@odata.nextLink"];
    if (nextLink && messages.length < MICROSOFT_MESSAGE_LIMIT) {
      const next = new URL(nextLink);
      if (next.origin !== new URL(GRAPH_BASE).origin) {
        throw new Error("Microsoft Graph returned an invalid message pagination URL.");
      }
    }
    url = nextLink;
  }

  return { messages, nextCursor };
}

async function downloadAttachment(
  accessToken: string, providerMessageId: string, attachment: AttachmentRef, mailboxAddress: string,
  options?: AttachmentDownloadOptions,
): Promise<Buffer> {
  const path = `/messages/${encodeURIComponent(providerMessageId)}/attachments/${encodeURIComponent(attachment.id)}`;
  const response = await graphRequest(
    graphMailboxUrl(mailboxAddress, options ? `${path}/$value` : path),
    accessToken,
    "attachment download",
    { headers: { Prefer: IMMUTABLE_ID_PREFER }, signal: options?.signal }
  );
  if (options) return readAttachmentBytes(response, options.maxBytes);
  const data = await response.json() as { contentBytes: string };
  return Buffer.from(data.contentBytes, "base64");
}

export const microsoftGraphProvider = { getNewMessages, getRecipients, listAttachments, listInlineAttachments, downloadAttachment } satisfies MailProvider;

type GraphBody = { content: string; contentType?: string };

export interface GraphSentMessage extends GraphRecipients {
  id: string;
  conversationId: string;
  sentDateTime: string;
  internetMessageId?: string;

  uniqueBody?: GraphBody;
  bccRecipients?: GraphAddress[];
  body: GraphBody;
}

interface SentCursor {
  sentAt: string;
  processedIds: string[];
}

export async function* listSentMessages(
  accessToken: string, cursor: string, mailboxAddress: string, signal?: AbortSignal,
) {
  const checkpoint = cursor.startsWith("{") ? JSON.parse(cursor) as SentCursor : null;
  let sentAt = checkpoint?.sentAt ?? cursor;
  let idsAtTimestamp = [...(checkpoint?.processedIds ?? [])];
  const seen = new Set(idsAtTimestamp);
  const filter = encodeURIComponent("sentDateTime " + (checkpoint ? "ge " : "gt ") + sentAt);
  const base = graphMailboxUrl(mailboxAddress, "/mailFolders/sentitems/messages");
  const fields = "id,conversationId,sentDateTime,internetMessageId,subject,uniqueBody,body,bccRecipients," + RECIPIENT_FIELDS;
  let url: string | undefined = base + "?$filter=" + filter + "&$orderby=sentDateTime asc&$top=50&$select=" + fields;
  const pages = new Set<string>();
  let count = 0;

  while (url) {
    if (pages.has(url) || new URL(url).origin !== new URL(GRAPH_BASE).origin) {
      throw new Error("Microsoft Graph returned an invalid Sent Items pagination URL.");
    }
    pages.add(url);
    const response = await graphRequest(url, accessToken, "Sent Items list", {
      signal,
      headers: { Prefer: 'outlook.body-content-type="html", ' + IMMUTABLE_ID_PREFER },
    });
    const page = await response.json() as { value: GraphSentMessage[]; "@odata.nextLink"?: string };
    for (const message of page.value) {
      signal?.throwIfAborted();
      if (seen.has(message.id)) continue;
      if (!message.id || !message.conversationId || !Number.isFinite(Date.parse(message.sentDateTime))) {
        throw new Error("Microsoft Graph returned an invalid Sent Items message.");
      }
      if (message.sentDateTime !== sentAt) idsAtTimestamp = [];
      sentAt = message.sentDateTime;
      idsAtTimestamp.push(message.id);
      seen.add(message.id);
      yield { message, cursor: JSON.stringify({ sentAt, processedIds: idsAtTimestamp } satisfies SentCursor) };
      if (++count === MICROSOFT_MESSAGE_LIMIT) return;
    }
    url = page["@odata.nextLink"];
  }
}

export async function isMissingDraft(
  accessToken: string, mailboxAddress: string, id: string, signal?: AbortSignal,
): Promise<boolean> {
  try {
    await graphRequest(
      graphMailboxUrl(mailboxAddress, "/messages/" + encodeURIComponent(id) + "?$select=isDraft"),
      accessToken, "draft check", { signal, headers: { Prefer: IMMUTABLE_ID_PREFER } },
    );
    return false;
  } catch (error) {
    if (error instanceof MailboxRequestError && error.status === 404) return true;
    throw error;
  }
}
