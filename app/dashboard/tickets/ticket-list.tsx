"use client";

import { ticketReference } from "@/lib/tickets/reference";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Archive, Search } from "lucide-react";
import { ImeldLogo } from "@/components/brand/imeld-logo";
import { InboxTrayIllustration } from "@/components/brand/illustrations";
import { CustomerNotIncludedBadge } from "@/components/recipient-badge";
import { MobileFolders } from "@/components/dashboard/nav";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { filterInbox, folderHref, FOLDERS, groupInbox, inboxFields, inboxFilters, selectedFolder, ticketHref, TICKETS_PATH, type Folder, type InboxMailbox, type InboxRow } from "@/lib/tickets/inbox";
import type { TicketViewer } from "@/lib/tickets/queries";
import { cn } from "@/lib/utils";
import { QueueControls } from "./queue-controls";
import { TicketAvatar } from "./ticket-avatar";
import { TicketPriorityLabel, TicketStatusLabel } from "./ticket-labels";
import { TicketRows } from "./ticket-rows";
import { LocalTime } from "./local-time";
import { NewTicketActivity, TicketRefreshButton, useTicketActivity } from "./live-ticket-refresh";
import { ProcessingChip } from "./processing";
import { PROCESSING_STEPS } from "@/lib/tickets/activity";

const subscribe = () => () => {};
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverTimeZone = () => "UTC";

export function TicketList({ rows, viewer, counts, mailboxes, now }: {
  rows: InboxRow[];
  viewer: TicketViewer;
  counts: Record<Folder, number>;
  mailboxes: InboxMailbox[];
  now: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const query = new URLSearchParams(params);
  const [search, setSearch] = useState("");
  const { processing, mailboxChecks } = useTicketActivity();
  const timeZone = useSyncExternalStore(subscribe, browserTimeZone, serverTimeZone);
  const admin = viewer.role === "admin";
  const queue = selectedFolder(query, admin);
  const fields = inboxFields(mailboxes, admin);
  const filters = inboxFilters(query, fields);
  const visible = filterInbox(rows, viewer, queue, filters, search);
  const groups = queue === "inbox" ? groupInbox(visible, new Date(now), timeZone) : [{ label: "", rows: visible }];
  const lastPolledAt = mailboxes.reduce<Date | null>((latest, box) => {
    if (filters.mailbox && filters.mailbox !== box.id) return latest;
    const live = mailboxChecks[box.id];
    const checked = live === undefined ? box.lastPolledAt : live === null ? null : new Date(live);
    return checked && (!latest || checked > latest) ? checked : latest;
  }, null);
  const showFiled = admin && queue === "inbox" && counts.triaged_out > 0;
  const filedQuery = new URLSearchParams(query);
  filedQuery.delete("status");
  if (filedQuery.get("filter") === "escalated") filedQuery.delete("filter");
  const title = FOLDERS.find(({ value }) => value === queue)?.label;
  const emptyDescription = Object.keys(filters).length || search.trim() ? "Try removing a filter or selecting another queue."
    : queue === "needs_review" ? "New email is checked every minute."
    : !admin && rows.length === 0 ? "Tickets appear here once an admin assigns one to you."
    : rows.length === 0 ? "Connect a mailbox in Integrations to receive tickets."
    : "Select another queue to see more tickets.";

  function selectMailbox(id: string) {
    const next = new URLSearchParams(query);
    if (id) next.set("mailbox", id);
    else next.delete("mailbox");
    router.push(ticketHref(next, pathname.split("/")[3]), { scroll: false });
  }

  return (
    <>
      <header className="shrink-0 border-b md:px-4 md:pt-4 md:pb-3">
        <div className="evergreen-rail flex min-w-0 flex-col gap-3 bg-sidebar px-4 pt-4 pb-3 text-sidebar-foreground md:contents md:text-foreground">
          <div className="flex items-center justify-between gap-2 md:hidden">
            <ImeldLogo className="h-8 w-auto" />
            <TicketRefreshButton />
          </div>
          <div className="flex min-w-0 items-center justify-between gap-2 md:mb-3">
            <h1 className="text-[26px] leading-tight tracking-tight max-md:text-[30px]">{title}</h1>
            <div className="flex shrink-0 items-center gap-1 text-[13px] text-sidebar-muted md:text-muted-foreground">
              <TicketRefreshButton className="hidden md:inline-flex" />
              {lastPolledAt && <span>Checked <LocalTime at={lastPolledAt} format="checked" /></span>}
            </div>
          </div>
          {pathname === TICKETS_PATH && <NewTicketActivity className="self-start md:mb-2" />}
          <div className="flex min-w-0 gap-2 md:mb-2">
            <InputGroup className="inbox-search h-11 min-w-0 flex-1 md:h-9">
              <InputGroupAddon aria-hidden="true" className="pl-2.5"><Search /></InputGroupAddon>
              <InputGroupInput type="search" aria-label="Search email" placeholder="Search email" value={search} onChange={(event) => setSearch(event.target.value)} />
            </InputGroup>
            <NativeSelect aria-label="Mailbox" value={filters.mailbox ?? ""} onChange={(event) => selectMailbox(event.target.value)}
              size="sm" className="evergreen-select hidden min-w-0 basis-[142px] md:block">
              <NativeSelectOption value="">All mailboxes</NativeSelectOption>
              {mailboxes.map(({ id, address }) => <NativeSelectOption key={id} value={id}>{address}</NativeSelectOption>)}
            </NativeSelect>
          </div>
          <MobileFolders role={viewer.role} counts={counts} />
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 px-4 py-2 md:p-0">
          <NativeSelect aria-label="Mailbox" value={filters.mailbox ?? ""} onChange={(event) => selectMailbox(event.target.value)}
            className="evergreen-select min-w-0 flex-1 md:hidden">
            <NativeSelectOption value="">All mailboxes</NativeSelectOption>
            {mailboxes.map(({ id, address }) => <NativeSelectOption key={id} value={id}>{address}</NativeSelectOption>)}
          </NativeSelect>
          <QueueControls queue={queue} fields={fields} filters={filters} query={query} isAdmin={admin} />
        </div>
      </header>
      <TicketRows key={JSON.stringify([queue, filters, search])} rows={visible} viewer={viewer}>
        {({ selected, busy, toggle }) => (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {!visible.length && (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia><InboxTrayIllustration className="max-w-full" /></EmptyMedia>
                  <h2 className="font-heading text-xl font-extrabold">{queue === "needs_review" ? "Nothing needs review" : "No tickets in this queue"}</h2>
                  <EmptyDescription>{emptyDescription}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
            {groups.map((group) => (
              <section key={group.label} aria-label={group.label || undefined}>
                {group.label && <h2 className="px-4 pt-3 pb-1.5 text-[13px] font-semibold text-muted-foreground">{group.label}</h2>}
                <ul aria-label="Tickets">
                  {group.rows.map((ticket) => {
                    const work = processing.get(ticket.id);
                    const preview = work?.step ? PROCESSING_STEPS[work.step] : ticket.preview?.replace(/\s+/g, " ").trim();
                    const current = pathname === "/dashboard/tickets/" + ticket.id;
                    const emphasized = ticket.status === "new" || ticket.status === "pending_review";
                    const tag = ticket.status === "pending_review"
                      ? ticket.approvalKind === "send_email" ? "Reply ready" : ticket.approvalKind === "escalate" ? "Needs a person" : undefined
                      : undefined;
                    return (
                      <li key={ticket.id} data-testid="ticket-row" className={cn("flex min-w-0 border-b hover:bg-muted", current && "bg-tint hover:bg-tint")}>
                        <label className="hidden w-10 shrink-0 justify-center pt-5 md:flex">
                          <input type="checkbox" className="size-4 accent-primary" aria-label={"Select " + ticket.subject}
                            checked={selected.includes(ticket.id)} disabled={busy}
                            onChange={(event) => toggle(ticket.id, event.target.checked)} />
                        </label>
                        <Link href={ticketHref(query, ticket.id)} aria-label={ticket.subject} aria-current={current ? "page" : undefined} scroll={false}
                          className="flex min-w-0 flex-1 items-start gap-3 py-3 pr-4 text-sm max-md:pl-4 focus-visible:outline-offset-[-2px]">
                          <TicketAvatar name={ticket.senderName} email={ticket.requesterEmail} className="size-9 max-md:size-11" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline gap-2">
                              <span className={cn("min-w-0 flex-1 truncate", emphasized && "font-semibold")}>{ticket.senderName ?? ticket.requesterEmail}</span>
                              <span className={cn("max-w-[55%] shrink-0 truncate text-[13px]", emphasized ? "font-semibold text-tint-ink" : "text-muted-foreground")}>
                                <LocalTime at={ticket.lastMessageAt} format={group.label === "Earlier" || !group.label ? "full" : "activity"} />
                              </span>
                            </div>
                            <div className={cn("truncate font-heading", emphasized ? "font-extrabold" : "font-bold")} title={ticket.subject}><span className="mr-1.5 text-xs text-muted-foreground">{ticketReference(ticket.number)}</span>{ticket.subject}</div>
                            {preview && <div className="truncate text-muted-foreground">{preview}</div>}
                            <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                              {work ? <ProcessingChip /> : <TicketStatusLabel status={ticket.status} tag={tag} />}
                              {(ticket.priority === "high" || ticket.priority === "urgent") && <TicketPriorityLabel priority={ticket.priority} />}
                              {ticket.customerNotIncluded && <CustomerNotIncludedBadge />}
                              <span data-testid="ticket-mailbox" className="max-w-full truncate text-xs text-muted-foreground" title={ticket.mailbox.address}>
                                {ticket.mailbox.address}
                              </span>
                            </div>
                          </div>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
            {showFiled && (
              <Link href={folderHref(filedQuery, "triaged_out", admin)} scroll={false} className="flex min-h-16 items-center gap-3 px-4 py-3 text-sm hover:bg-muted md:pl-10">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-status-filed text-status-filed-ink"><Archive className="size-4" /></span>
                {counts.triaged_out} {counts.triaged_out === 1 ? "email needs" : "emails need"} no reply
              </Link>
            )}
          </div>
        )}
      </TicketRows>
    </>
  );
}
