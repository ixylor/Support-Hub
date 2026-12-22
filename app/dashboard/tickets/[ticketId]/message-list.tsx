"use client";

import { useSyncExternalStore } from "react";
import { ChevronDownIcon, PaperclipIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { splitQuotedContent } from "@/lib/tickets/quote-trim";
import { decodeHtmlEntities } from "@/lib/mail/html-to-text";
import { decodeLegacyEmailText, splitEmailHtml } from "@/lib/mail/email-html";
import { TicketAvatar } from "../ticket-avatar";
import type { TicketMessageWithAttachments } from "@/lib/tickets/queries";
import { LocalTime } from "../local-time";
import { EmailFrame } from "./email-frame";

const subscribe = () => () => {};
const browserDocument = () => document;
const serverDocument = () => null;

// Content types safe to render as an inline <img> preview. Kept in sync
// with the inline allowlist the attachment route enforces server-side —
// this list only controls whether we *try* an <img>, the route decides
// what actually gets served inline.
const PREVIEWABLE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
]);

export type MessageListAttachment = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
};

export type MessageListItem = TicketMessageWithAttachments;

function deliveryLabel(message: MessageListItem): string {
  if (message.direction === "inbound") return "Received";
  if (message.delivery === "drafted") return "Saved as draft in Outlook";
  if (message.delivery === "discarded") return "Draft discarded";
  return message.sentVia === "outlook" || message.draftBody !== null ? "Sent from Outlook" : "Sent";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function AttachmentItem({ attachment }: { attachment: MessageListAttachment }) {
  const href = `/api/attachments/${attachment.id}`;
  const mimeType = attachment.contentType.split(";")[0]?.trim().toLowerCase() ?? "";

  if (PREVIEWABLE_IMAGE_TYPES.has(mimeType)) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className="block w-fit max-w-full break-words">
        {/* eslint-disable-next-line @next/next/no-img-element -- attacker-controlled remote-ish content served from our own route, not an optimizable local asset */}
        <img
          src={href}
          alt={attachment.filename}
          className="max-h-40 max-w-full rounded-none border object-contain"
        />
        <span className="mt-1 block text-xs text-muted-foreground">
          {attachment.filename} ({formatBytes(attachment.sizeBytes)})
        </span>
      </a>
    );
  }

  return (
    <a
      href={href}
      className="flex items-center gap-1.5 text-sm text-foreground max-md:min-h-11 underline underline-offset-2 hover:text-primary"
    >
      <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 break-words">
        {attachment.filename} <span className="text-muted-foreground">({formatBytes(attachment.sizeBytes)})</span>
      </span>
    </a>
  );
}

function MessageBody({ message }: { message: MessageListItem }) {
  const doc = useSyncExternalStore(subscribe, browserDocument, serverDocument);
  const inbound = message.direction === "inbound" && !message.isWebSubmission;
  const html = doc && !message.isWebSubmission && message.bodyHtml ? splitEmailHtml(message.bodyHtml, doc) : null;
  const text = inbound && !message.bodyHtml
    ? doc ? decodeLegacyEmailText(message.body, doc) : decodeHtmlEntities(message.body)
    : message.body;
  const { visible, quoted } = html?.visible ? html
    : inbound ? splitQuotedContent(text) : { visible: text, quoted: null };
  const renderBody = (value: string, history = false) => html?.visible
    ? <EmailFrame markup={value} title={history ? "Quoted email history" : `Email from ${message.senderEmail}`} />
    : <p className="max-w-[70ch] whitespace-pre-wrap break-words text-[15px] leading-[1.65]">{value}</p>;
  if (!quoted) return renderBody(visible);

  return (
    <div>
      {renderBody(visible)}
      <Collapsible>
        <CollapsibleTrigger className="group mt-2 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronDownIcon className="size-3 group-data-[panel-open]:rotate-180" />
          <span className="group-data-[panel-open]:hidden">Show quoted text</span>
          <span className="hidden group-data-[panel-open]:inline">Hide quoted text</span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="mt-2 border-l-2 pl-3 text-muted-foreground">{renderBody(quoted, true)}</div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

export function MessageList({ messages }: { messages: MessageListItem[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {messages.length === 0 ? <p className="rounded-lg border p-6 text-sm text-muted-foreground">No messages yet.</p> : null}
      {messages.map((message, index) => (
        <article key={message.id} className="border-b pb-4 last:border-0">
          <Collapsible defaultOpen={index === messages.length - 1}>
          <CollapsibleTrigger className="group flex min-h-11 w-full min-w-0 flex-wrap items-center gap-3 text-left">
            <TicketAvatar name={message.senderName} email={message.senderEmail} className="size-10 max-md:size-11" />
            <div className="min-w-0 flex-1">
              <p className="break-words text-[15px] font-semibold">
                {message.senderName || message.senderEmail}
              </p>
              {message.senderName && <p className="break-all text-xs text-muted-foreground">{message.senderEmail}</p>}
              <span className="sr-only">{message.direction === "inbound" ? "Customer" : "Support"}</span>
              <p className="text-xs text-muted-foreground md:hidden"><LocalTime at={message.sentAt} format="calendar" /></p>
            </div>
            <span className="hidden text-xs text-muted-foreground md:inline"><LocalTime at={message.sentAt} format="calendar" /></span>
            {message.direction === "outbound" ? <Badge variant="secondary" className="max-w-full whitespace-normal">{deliveryLabel(message)}</Badge> : null}
            <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-data-[panel-open]:rotate-180" />
          </CollapsibleTrigger>
          <CollapsibleContent><div className="pt-3 pb-1.5 md:pl-[52px]">
            <MessageBody message={message} />
            {message.draftBody !== null && message.draftBody !== message.body ? (
              <Collapsible>
                <CollapsibleTrigger className="group mt-2 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                  <ChevronDownIcon className="size-3 group-data-[panel-open]:rotate-180" />
                  Edited in Outlook
                  <span className="group-data-[panel-open]:hidden">· Show original draft</span>
                  <span className="hidden group-data-[panel-open]:inline">· Hide original draft</span>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <p className="mt-2 max-w-[70ch] whitespace-pre-wrap break-words border-l-2 pl-3 text-sm text-muted-foreground">
                    {message.draftBody}
                  </p>
                </CollapsibleContent>
              </Collapsible>
            ) : null}
            {message.attachments.length > 0 ? (
              <ul className="mt-3 flex flex-col gap-2 border-t pt-3">
                {message.attachments.map((attachment) => (
                  <li key={attachment.id}>
                    <AttachmentItem attachment={attachment} />
                  </li>
                ))}
              </ul>
            ) : null}
          </div></CollapsibleContent>
          </Collapsible>
        </article>
      ))}
    </div>
  );
}
