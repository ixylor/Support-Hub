import { randomUUID } from "node:crypto";
import { getAccessToken } from "@/lib/mailbox/access-token";
import type { MailboxConnection } from "@/lib/mailbox/connection";
import { textToEmailHtml } from "../text-to-html";
import type { MailTransport, OutboundMessage, SentMessage } from "../transport";

const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

function encodedSubject(subject: string): string {
  return `=?UTF-8?B?${Buffer.from(subject.replace(/[\r\n]/g, " "), "utf8").toString("base64")}?=`;
}

function mimePart(contentType: "text/plain" | "text/html", content: string): string {
  const encoded = Buffer.from(content, "utf8").toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? "";
  return ["Content-Type: " + contentType + "; charset=UTF-8", "Content-Transfer-Encoding: base64", "", encoded].join("\r\n");
}

function encodeRawMessage(message: OutboundMessage): string {
  if (/[\r\n]/.test(message.to)) {
    throw new Error("The recipient address contains an invalid line break.");
  }

  const boundary = "reply-" + randomUUID();
  const headers = [
    `To: ${message.to}`,
    `Subject: ${encodedSubject(message.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="' + boundary + '"',
  ];
  if (message.inReplyTo) headers.push(`In-Reply-To: ${message.inReplyTo}`);
  if (message.references.length > 0) headers.push(`References: ${message.references.join(" ")}`);

  const raw = [
    ...headers, "",
    "--" + boundary, mimePart("text/plain", message.bodyText),
    "--" + boundary, mimePart("text/html", message.bodyHtml ?? textToEmailHtml(message.bodyText)),
    "--" + boundary + "--", "",
  ].join("\r\n");
  return Buffer.from(raw, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function headerValue(headers: Array<{ name: string; value: string }> | undefined, name: string): string | null {
  return headers?.find((header) => header.name.toLowerCase() === name.toLowerCase())?.value ?? null;
}

export function createGoogleWorkspaceTransport(connection: MailboxConnection): MailTransport {
  return {
    async send(message: OutboundMessage): Promise<SentMessage> {
      const syntheticThread = message.threadId?.startsWith("web-");
      const threadId = syntheticThread ? undefined : message.threadId;
      if (!message.initialWebReply && !threadId && !(syntheticThread && message.inReplyTo)) {
        throw new Error("Cannot send a Google Workspace reply without its Gmail thread id.");
      }

      const token = await getAccessToken(connection);
      const response = await fetch(`${GMAIL_BASE}/messages/send`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw: encodeRawMessage(message), threadId: message.initialWebReply ? undefined : threadId }),
      });
      if (!response.ok) {
        throw new Error(`Gmail send failed: ${response.status} ${await response.text()}`);
      }

      const sent = (await response.json()) as { id: string; threadId?: string };
      const receipt = {
        providerMessageId: sent.id,
        delivery: "sent" as const,
        ...(message.initialWebReply && sent.threadId ? { providerThreadId: sent.threadId } : {}),
      };
      try {
        const metadataResponse = await fetch(
          `${GMAIL_BASE}/messages/${encodeURIComponent(sent.id)}?format=metadata&metadataHeaders=Message-ID`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (!metadataResponse.ok) {
          return { ...receipt, messageIdHeader: null };
        }
        const metadata = (await metadataResponse.json()) as {
          payload?: { headers?: Array<{ name: string; value: string }> };
        };
        return {
          ...receipt,
          messageIdHeader: headerValue(metadata.payload?.headers, "Message-ID"),
        };
      } catch {
        // Sending already succeeded. A metadata read failure must not make the
        // caller retry or report the email itself as failed.
        return { ...receipt, messageIdHeader: null };
      }
    },

    async verify(): Promise<void> {
      const token = await getAccessToken(connection);
      const response = await fetch(`${GMAIL_BASE}/profile`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error(`Gmail mailbox check failed: ${response.status}`);
      const profile = await response.json() as { emailAddress: string };
      if (profile.emailAddress.toLowerCase() !== connection.mailboxAddress.toLowerCase()) {
        throw new Error("The Google Workspace credentials belong to a different mailbox.");
      }
    },
  };
}
