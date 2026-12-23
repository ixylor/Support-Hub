"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDownIcon, PaperclipIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CustomerNotIncludedBadge, RecipientBadge } from "@/components/recipient-badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { splitQuotedContent } from "@/lib/tickets/quote-trim";
import { decodeHtmlEntities } from "@/lib/mail/html-to-text";
import { decodeLegacyEmailText, emailPictureIds, renderEmailPictures, splitEmailHtml } from "@/lib/mail/email-html";
import { MAX_MESSAGE_PICTURES, mediaType, RASTER_IMAGE_TYPES } from "@/lib/mail/inline-picture";
import { includesRecipient, type ReplyRecipients } from "@/lib/mail/recipients";
import { TicketAvatar } from "../ticket-avatar";
import type { TicketMessageWithAttachments } from "@/lib/tickets/queries";
import { LocalTime } from "../local-time";
import { EmailFrame } from "./email-frame";
import { attachmentFailure, useInlinePictures } from "./inline-pictures";

const subscribe = () => () => {};
const browserDocument = () => document;
const serverDocument = () => null;

export type MessageListAttachment = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
};

export type MessageListItem = Omit<TicketMessageWithAttachments, "recipients"> & { recipients?: ReplyRecipients | null };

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

function AttachmentPreview({ attachment, href }: { attachment: MessageListAttachment; href: string }) {
  const [preview, setPreview] = useState<{ src: string } | { error: string } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    const unavailable = "Preview unavailable.";
    let objectUrl: string | undefined;
    void fetch(href, { signal: request.signal }).then(async (response) => {
      if (!response.ok) {
        const error = await attachmentFailure(response, unavailable);
        if (!request.signal.aborted) setPreview({ error });
        return;
      }
      if (!RASTER_IMAGE_TYPES.has(mediaType(response.headers.get("Content-Type") ?? ""))) {
        void response.body?.cancel().catch(() => {});
        if (!request.signal.aborted) setPreview({ error: unavailable });
        return;
      }
      const blob = await response.blob();
      if (request.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setPreview({ src: objectUrl });
    }).catch(() => {
      if (!request.signal.aborted) setPreview({ error: unavailable });
    });
    return () => {
      request.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [href]);

  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="block w-fit max-w-full break-words">
      {preview && "src" in preview && (
        // eslint-disable-next-line @next/next/no-img-element -- authenticated attachment preview
        <img src={preview.src} alt={attachment.filename} className="max-h-40 max-w-full rounded-none border object-contain"
          onError={() => setPreview({ error: "The picture could not be displayed." })} />
      )}
      <span className="mt-1 block text-xs text-muted-foreground">
        {attachment.filename} ({formatBytes(attachment.sizeBytes)})
      </span>
      {preview && "error" in preview && <span className="block text-xs text-muted-foreground">{preview.error}</span>}
    </a>
  );
}

function AttachmentItem({ attachment, preview }: { attachment: MessageListAttachment; preview: boolean }) {
  const href = `/api/attachments/${attachment.id}`;
  if (preview && RASTER_IMAGE_TYPES.has(mediaType(attachment.contentType))) {
    return <AttachmentPreview attachment={attachment} href={href} />;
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

function MessageContent({ message }: { message: MessageListItem }) {
  const doc = useSyncExternalStore(subscribe, browserDocument, serverDocument);
  const [historyOpen, setHistoryOpen] = useState(false);
  const inbound = message.direction === "inbound" && !message.isWebSubmission;
  const html = useMemo(() => doc && !message.isWebSubmission && message.bodyHtml ? splitEmailHtml(message.bodyHtml, doc) : null,
    [doc, message.bodyHtml, message.isWebSubmission]);
  const text = inbound && !message.bodyHtml
    ? doc ? decodeLegacyEmailText(message.body, doc) : decodeHtmlEntities(message.body)
    : message.body;
  const { visible, quoted } = html?.visible ? html
    : inbound ? splitQuotedContent(text) : { visible: text, quoted: null };
  const ids = useMemo(() => ({
    visible: html?.visible && doc ? emailPictureIds(html.visible, doc) : [],
    quoted: html?.quoted && doc ? emailPictureIds(html.quoted, doc) : [],
  }), [html, doc]);
  const requested = useMemo(() => new Set([...new Set([...ids.visible, ...(historyOpen ? ids.quoted : [])])]
    .slice(0, MAX_MESSAGE_PICTURES)), [ids, historyOpen]);
  const { pictures, retry } = useInlinePictures(message.id, requested);
  const mainBody = html?.visible && doc ? renderEmailPictures(visible, doc, pictures, requested) : null;
  const quotedBody = historyOpen && html?.quoted && doc ? renderEmailPictures(html.quoted, doc, pictures, requested) : null;
  const shown = new Set<string>();
  for (const { id, kind } of [...(mainBody?.actions ?? []), ...(quotedBody?.actions ?? [])]) {
    if (kind !== "open") continue;
    const picture = pictures.get(id);
    if (picture?.kind === "ready") for (const attachmentId of picture.attachmentIds) shown.add(attachmentId);
  }
  const stillLoading = [...requested].some((id) => !pictures.has(id));
  // Until the quoted part is resolved, a thumbnail could fetch a hidden picture.
  const preview = (message.isWebSubmission || doc !== null) && !stillLoading && (historyOpen || ids.quoted.length === 0);
  const attachments = message.attachments.filter((attachment) => !shown.has(attachment.id));
  const plainBody = (value: string) => <p className="max-w-[70ch] whitespace-pre-wrap break-words text-[15px] leading-[1.65]">{value}</p>;

  return (
    <div className="pt-3 pb-1.5 md:pl-[52px]">
      {mainBody ? <EmailFrame {...mainBody} pictures={pictures} retry={retry} title={`Email from ${message.senderEmail}`} /> : plainBody(visible)}
      {quoted && <Collapsible open={historyOpen} onOpenChange={setHistoryOpen}>
        <CollapsibleTrigger className="group mt-2 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronDownIcon className="size-3 group-data-[panel-open]:rotate-180" />
          <span className="group-data-[panel-open]:hidden">Show quoted text</span>
          <span className="hidden group-data-[panel-open]:inline">Hide quoted text</span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          {historyOpen && <div className="mt-2 border-l-2 pl-3 text-muted-foreground">
            {quotedBody ? <EmailFrame {...quotedBody} pictures={pictures} retry={retry} title="Quoted email history" /> : plainBody(quoted)}
          </div>}
        </CollapsibleContent>
      </Collapsible>}
      {message.draftBody !== null && message.draftBody !== message.body && <Collapsible>
        <CollapsibleTrigger className="group mt-2 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronDownIcon className="size-3 group-data-[panel-open]:rotate-180" />
          Edited in Outlook
          <span className="group-data-[panel-open]:hidden">Â· Show original draft</span>
          <span className="hidden group-data-[panel-open]:inline">Â· Hide original draft</span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p className="mt-2 max-w-[70ch] whitespace-pre-wrap break-words border-l-2 pl-3 text-sm text-muted-foreground">
            {message.draftBody}
          </p>
        </CollapsibleContent>
      </Collapsible>}
      {attachments.length > 0 && <ul className="mt-3 flex flex-col gap-2 border-t pt-3">
        {attachments.map((attachment) => <li key={attachment.id}>
          <AttachmentItem attachment={attachment} preview={preview} />
        </li>)}
      </ul>}
    </div>
  );
}

type RecipientContext = { customer: string; mailboxAddress: string };

function MessageRecipients({ message, recipients, customer, mailboxAddress }: RecipientContext & {
  message: MessageListItem;
  recipients: ReplyRecipients;
}) {
  const [expanded, setExpanded] = useState(false);
  const people = (["to", "cc"] as const).flatMap((line) => recipients[line]
    .map((person, index) => ({ person, line, label: index === 0 ? (line === "to" ? "To" : "Cc") : undefined })));
  const warn = message.direction === "outbound" && message.delivery !== "discarded" && !includesRecipient(recipients, customer);
  if (!people.length && !warn) return null;

  const overflow = people.length > 4 ? people.length - 3 : 0;
  const badge = ({ person, line, label }: (typeof people)[number]) => (
    <span key={line + person.address} className="inline-flex min-w-0 max-w-full items-center gap-1">
      {label && <span className="text-xs text-muted-foreground">{label}</span>}
      <RecipientBadge person={person} customer={customer} mailboxAddress={mailboxAddress} />
    </span>
  );
  return <div role="group" aria-label="Message recipients" className="mt-1.5 flex flex-wrap items-center gap-1.5 md:ml-[52px]">
    {people.slice(0, overflow ? 3 : undefined).map(badge)}
    {overflow > 0 && <Button type="button" variant="ghost" size="xs"
      aria-expanded={expanded} aria-label={expanded ? "Show fewer recipients" : `Show ${overflow} more recipients`}
      onClick={() => setExpanded((visible) => !visible)}>
      {expanded ? "Show less" : `+${overflow}`}
    </Button>}
    {expanded && people.slice(3).map(badge)}
    {warn && <CustomerNotIncludedBadge />}
  </div>;
}

function MessageArticle({ message, recipients, defaultOpen, ...context }: RecipientContext & {
  message: MessageListItem;
  recipients?: ReplyRecipients | null;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <article className="border-b pb-4 last:border-0">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="group flex min-h-11 w-full min-w-0 flex-wrap items-center gap-3 text-left">
          <TicketAvatar name={message.senderName} email={message.senderEmail} className="size-10 max-md:size-11" />
          <div className="min-w-0 flex-1">
            <p className="break-words text-[15px] font-semibold">{message.senderName || message.senderEmail}</p>
            {message.senderName && <p className="break-all text-xs text-muted-foreground">{message.senderEmail}</p>}
            <span className="sr-only">{message.direction === "inbound" ? "Customer" : "Support"}</span>
            <p className="text-xs text-muted-foreground md:hidden"><LocalTime at={message.sentAt} format="calendar" /></p>
          </div>
          <span className="hidden text-xs text-muted-foreground md:inline"><LocalTime at={message.sentAt} format="calendar" /></span>
          {message.direction === "outbound" && <Badge variant="secondary" className="max-w-full whitespace-normal">{deliveryLabel(message)}</Badge>}
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-data-[panel-open]:rotate-180" />
        </CollapsibleTrigger>
        {recipients && <MessageRecipients message={message} recipients={recipients} {...context} />}
        <CollapsibleContent>{open && <MessageContent message={message} />}</CollapsibleContent>
      </Collapsible>
    </article>
  );
}

export function MessageList({ messages, ticketId, canBackfill, ...context }: RecipientContext & {
  messages: MessageListItem[];
  ticketId: string;
  canBackfill?: boolean;
}) {
  const request = useRef<Promise<Record<string, ReplyRecipients>> | null>(null);
  const [backfilled, setBackfilled] = useState<Record<string, ReplyRecipients>>({});
  useEffect(() => {
    if (!canBackfill) return;
    let active = true;
    request.current ??= fetch("/api/tickets/" + ticketId + "/recipients", { method: "POST" })
      .then((response) => response.ok ? response.json() : {}).catch(() => ({}));
    void request.current.then((recipients) => {
      if (active) setBackfilled(recipients);
    });
    return () => { active = false; };
  }, [canBackfill, ticketId]);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {messages.length === 0 && <p className="rounded-lg border p-6 text-sm text-muted-foreground">No messages yet.</p>}
      {messages.map((message, index) => <MessageArticle key={message.id} message={message}
        recipients={message.recipients ?? backfilled[message.id]} defaultOpen={index === messages.length - 1} {...context} />)}
    </div>
  );
}
