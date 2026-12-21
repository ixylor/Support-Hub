import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { getTicketWithMessages, listRelatedTickets, listTicketAssignments, type TicketViewer } from "@/lib/tickets/queries";
import { CATEGORY_LABELS, STATUS_LABELS } from "@/lib/tickets/labels";
import { TicketPriorityLabel, TicketStatusLabel } from "../ticket-labels";
import { Badge } from "@/components/ui/badge";
import { getPendingApproval } from "@/lib/workflow/approvals";
import { getApprovalCitations, getRunTimeline } from "@/lib/workflow/timeline";
import { getTicketRunAvailability } from "@/lib/workflow/run-availability";
import { getWorkflowSettings } from "@/lib/workflow/settings";
import { getActiveConnectionForMailbox, getMailboxConnection } from "@/lib/mailbox/connection";
import { MailboxBadge } from "@/components/mailbox-badge";
import { ApprovalPanel, type ApprovalProposal } from "./approval-panel";
import { MessageList } from "./message-list";
import { RunTimeline } from "./run-timeline";
import { ManualReply } from "./manual-reply";
import { TicketActions } from "./ticket-actions";
import { AssigneePicker, CategoryPicker, PriorityPicker, ResolveTicket, StatusPicker } from "../ticket-pickers";
import { LocalTime } from "../local-time";
import { LiveTicketRefresh } from "./live-ticket-refresh";
import { ReplyShortcut, TicketDetailsSection, TicketDetailsTrigger, TicketSidebar } from "./ticket-sidebar";

import { allowedTicketStatuses } from "@/lib/tickets/status-transitions";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function approvalProposal(value: unknown): ApprovalProposal {
  if (!value || typeof value !== "object") return {};
  const proposal = value as Record<string, unknown>;
  return {
    body: typeof proposal.body === "string" ? proposal.body : undefined,
    reason: typeof proposal.reason === "string" ? proposal.reason : undefined,
  };
}

export default async function TicketThreadPage({ params }: { params: Promise<{ ticketId: string }> }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");
  const viewer: TicketViewer = {
    id: session.user.id,
    role: (session.user as { role: "agent" | "admin" }).role,
  };
  const isAdmin = viewer.role === "admin";
  const { ticketId } = await params;
  if (!UUID_PATTERN.test(ticketId)) notFound();
  const ticket = await getTicketWithMessages(ticketId, viewer);
  if (!ticket) notFound();

  const [history, pendingApproval, timeline, run, settings, related, mailboxConnection] = await Promise.all([
    listTicketAssignments(ticket.id),
    getPendingApproval(ticket.id),
    getRunTimeline(ticket.id),
    getTicketRunAvailability(ticket.id),
    isAdmin ? getWorkflowSettings() : null,
    listRelatedTickets(ticket, viewer),
    getMailboxConnection(ticket.mailboxConnectionId),
  ]);
  const citations = pendingApproval ? await getApprovalCitations(pendingApproval.proposal) : [];
  const activeMailbox = mailboxConnection ? await getActiveConnectionForMailbox(mailboxConnection) : null;
  const mailUnavailable = !activeMailbox ? "The mailbox that received this ticket is disconnected." : undefined;
  const saveAsDraft = (activeMailbox?.sendMode ?? ticket.mailbox.sendMode) === "draft";
  const running = run.status === "running" || run.status === "queued";
  const latestMessage = ticket.messages.at(-1);
  const drafted = latestMessage?.direction === "outbound" && latestMessage.delivery === "drafted";
  const waiting = ticket.status === "waiting_on_customer";
  const canDelete = ticket.status === "resolved" || ticket.status === "triaged_out";
  const provider = ticket.mailboxProvider === "microsoft" ? "Outlook" : "Google Workspace";
  const receivedAt = ticket.messages.find(({ direction }) => direction === "inbound")?.sentAt ?? ticket.createdAt;
  const resolveReason = run.replyReason ?? (allowedTicketStatuses(ticket.status).includes("resolved") ? undefined : "Reopen the ticket before resolving it.");
  const replyAvailable = !pendingApproval && !running && !drafted && !waiting;

  const nextStep = pendingApproval ? (
    <ApprovalPanel key={pendingApproval.id} ticketId={ticket.id} approvalId={pendingApproval.id}
      kind={pendingApproval.kind} confidence={pendingApproval.confidence} proposal={approvalProposal(pendingApproval.proposal)}
      citations={citations} saveAsDraft={saveAsDraft} mailbox={ticket.mailbox} mailUnavailable={mailUnavailable} blockedReason={running ? run.replyReason : undefined} />
  ) : (
    <section className="space-y-2 rounded-md border bg-card p-3.5" aria-labelledby="next-step">
      <h2 id="next-step" className="text-base font-medium">Next step</h2>
      {running ? <p role="status" className="text-sm text-muted-foreground">Workflow {run.status === "queued" ? "queued" : "in progress"}. This page updates automatically.</p>
        : drafted ? <><p className="text-sm">Draft is in Outlook. Send it there.</p>
            <a className="inline-flex min-h-11 items-center text-sm underline underline-offset-2 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-20 max-md:min-h-14 max-md:border-t max-md:bg-background max-md:px-4" href="https://outlook.office.com/mail/drafts/" target="_blank" rel="noreferrer">Open in Outlook</a></>
        : <>{waiting ? <p className="text-sm text-muted-foreground">Waiting for the customer</p> : <p className="text-sm text-muted-foreground md:hidden">{mailUnavailable ?? "Reply to the customer or resolve the ticket."}</p>}
            <div className={waiting ? "flex gap-2 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-20 max-md:border-t max-md:bg-background max-md:p-3" : "hidden gap-2 md:flex"}>
              {!waiting ? <ReplyShortcut /> : null}
              <ResolveTicket ticketId={ticket.id} reason={resolveReason} />
            </div></>}
    </section>
  );

  const details = (
    <div className="min-w-0 space-y-1">
      <section className="pb-2">
        <h2 className="mb-1 text-base font-medium">Properties</h2>
        <dl className="grid grid-cols-[minmax(72px,0.7fr)_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-sm [&>dd]:min-w-0 [&>dt]:text-muted-foreground">
          <dt>Status</dt><dd>{isAdmin ? <StatusPicker ticketId={ticket.id} currentStatus={ticket.status} isAdmin blockedReason={run.replyReason} /> : STATUS_LABELS[ticket.status]}</dd>
          <dt>Priority</dt><dd>{isAdmin ? <PriorityPicker ticketId={ticket.id} currentPriority={ticket.priority} /> : <TicketPriorityLabel priority={ticket.priority} />}</dd>
          <dt>Category</dt><dd>{isAdmin ? <CategoryPicker ticketId={ticket.id} category={ticket.category} /> : ticket.category ? CATEGORY_LABELS[ticket.category] : "Uncategorized"}</dd>
          <dt>Assignee</dt><dd>{isAdmin ? <AssigneePicker ticketId={ticket.id} currentAssignee={ticket.assignee} currentUserId={viewer.id} /> : ticket.assignee?.name ?? "Unassigned"}</dd>
        </dl>
      </section>
      <TicketDetailsSection title="Customer">
        <p className="break-all text-sm">{ticket.requesterEmail}</p>
        <h3 className="mt-3 text-sm font-medium">Other tickets from this customer</h3>
        {related.length ? <ul>{related.map(({ id, subject }) => (
          <li key={id}><Link href={"/dashboard/tickets/" + id} title={subject} className="block truncate py-2.5 text-sm underline underline-offset-2">{subject}</Link></li>
        ))}</ul> : <p className="mt-1 text-[13px] text-muted-foreground">No other tickets.</p>}
      </TicketDetailsSection>
      <TicketDetailsSection title="Mailbox and source">
        <dl className="space-y-2 text-sm">
          <div><dt className="text-muted-foreground">Mailbox</dt><dd><MailboxBadge mailbox={ticket.mailbox} className="max-w-full" /></dd></div>
          <div><dt className="text-muted-foreground">Source</dt><dd>{ticket.source === "web" ? "Web form" : provider}</dd></div>
        </dl>
      </TicketDetailsSection>
      <TicketDetailsSection title="Activity">
        <RunTimeline entries={timeline} />
        {history.length ? <details className="border-t text-sm">
          <summary className="cursor-pointer py-3">Assignment history</summary>
          <ul className="space-y-2">{history.map((entry) => <li key={entry.id} className="break-words">
            {entry.assignedBy.name} ? {entry.assignee?.name ?? "Unassigned"} ? <LocalTime at={entry.createdAt} />
            {entry.remark ? <p className="text-muted-foreground">{entry.remark}</p> : null}
          </li>)}</ul>
        </details> : null}
      </TicketDetailsSection>
    </div>
  );

  return (
    <div className="mx-auto w-full min-w-0 max-w-[1120px] pb-20 md:pb-4">
      <LiveTicketRefresh />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,760px)_340px] lg:grid-rows-[auto_1fr] lg:gap-x-5">
        <header className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 lg:col-start-1">
          <Link href="/dashboard/tickets" className="col-start-1 row-start-1 inline-flex min-h-11 w-fit items-center rounded-md text-sm text-muted-foreground hover:underline">&larr; Tickets</Link>
          <div className="col-start-2 row-start-1 flex items-center gap-1 lg:row-start-2">
            <TicketDetailsTrigger>{details}</TicketDetailsTrigger>
            <TicketActions ticketId={ticket.id} viewerId={viewer.id} admin={isAdmin} canDelete={canDelete} retry={run.retry}
              assignedToViewer={viewer.id === ticket.assignee?.id}
              runReason={run.runReason ?? (settings?.isEnabled === false ? "The workflow is disabled." : undefined)} />
          </div>
          <h1 className="col-span-2 col-start-1 row-start-2 min-w-0 break-words text-2xl font-semibold leading-tight lg:col-span-1">{ticket.subject}</h1>
          <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
            <span className="break-all">{ticket.requesterEmail}</span>
            <MailboxBadge mailbox={ticket.mailbox} className="max-w-full" web={ticket.source === "web"} />
            {ticket.source === "email" && <Badge variant="outline">{provider}</Badge>}
            <LocalTime at={receivedAt} relative />
          </div>
          <div className="col-span-2"><TicketStatusLabel status={ticket.status} /></div>
        </header>
        <TicketSidebar nextStep={nextStep}>{details}</TicketSidebar>
        <section className="min-w-0 space-y-3 lg:col-start-1 lg:row-start-2" aria-labelledby="conversation">
          <h2 id="conversation" className="text-xl font-medium">Conversation <span className="text-sm text-muted-foreground tabular-nums">{ticket.messages.length}</span></h2>
          <MessageList messages={ticket.messages} />
          {!pendingApproval ? <ManualReply ticketId={ticket.id} saveAsDraft={saveAsDraft}
            mailbox={ticket.mailbox} mailUnavailable={mailUnavailable} hasMessages={ticket.messages.length > 0}
            showMobileAction={replyAvailable} mobileResolve={<ResolveTicket ticketId={ticket.id} reason={resolveReason} />} replyBlocked={run.replyReason} draftingBlocked={run.draftReason} /> : null}
        </section>
      </div>
    </div>
  );
}
