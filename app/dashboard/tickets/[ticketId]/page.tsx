import { cache } from "react";
import { ticketReference } from "@/lib/tickets/reference";
import { listConnectedRecipientAddresses } from "@/lib/mail/reply-recipients";
import { canReadMessageRecipients, displayRecipients } from "@/lib/mail/recipients";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { getTicketWithMessages, listRelatedTickets, listTicketAssignments, type TicketViewer } from "@/lib/tickets/queries";
import { getRenderedTicketActivity } from "@/lib/tickets/activity-query";
import { processingFailure } from "@/lib/tickets/activity";
import { CATEGORY_LABELS, STATUS_LABELS } from "@/lib/tickets/labels";
import { TicketPriorityLabel } from "../ticket-labels";
import { Alert, AlertTitle } from "@/components/ui/alert";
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
import { CopyTicketReference, TicketActions } from "./ticket-actions";
import { AssigneePicker, CategoryPicker, PriorityPicker, StatusPicker, TicketStatusAction } from "../ticket-pickers";
import { LocalTime } from "../local-time";
import { TicketDetailsSection, TicketReaderLayout, TicketRouteLink } from "./ticket-reader-layout";
import { RenderedTicketVersion } from "../live-ticket-refresh";
import { TicketReaderStatus, TicketWorkPanel } from "../processing";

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

const readTicket = cache(async (ticketId: string) => {
  if (!UUID_PATTERN.test(ticketId)) notFound();
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");
  const viewer: TicketViewer = {
    id: session.user.id,
    role: (session.user as { role: "agent" | "admin" }).role,
  };
  const ticket = await getTicketWithMessages(ticketId, viewer);
  if (!ticket) notFound();
  return { ticket, viewer };
});

type TicketPageProps = { params: Promise<{ ticketId: string }> };

export async function generateMetadata({ params }: TicketPageProps) {
  const { ticket } = await readTicket((await params).ticketId);
  return { title: ticketReference(ticket.number) + " " + ticket.subject };
}

export default async function TicketThreadPage({ params }: TicketPageProps) {
  const { ticketId } = await params;
  const { ticket, viewer } = await readTicket(ticketId);
  const isAdmin = viewer.role === "admin";
  const renderedActivity = await getRenderedTicketActivity(viewer.id, viewer.role);
  const canBackfill = ticket.messages.some(({ providerMessageId, recipients }) =>
    !recipients && providerMessageId && canReadMessageRecipients(providerMessageId));

  const [history, pendingApproval, timeline, run, settings, related, mailboxConnection, connectedAddresses] = await Promise.all([
    listTicketAssignments(ticket.id),
    getPendingApproval(ticket.id),
    getRunTimeline(ticket.id),
    getTicketRunAvailability(ticket.id),
    isAdmin ? getWorkflowSettings() : null,
    listRelatedTickets(ticket, viewer),
    getMailboxConnection(ticket.mailboxConnectionId),
    listConnectedRecipientAddresses(),
  ]);
  const own = new Set([ticket.mailbox.address, ...connectedAddresses].map((address) => address.toLowerCase()));
  const messages = ticket.messages.map((message) => {
    const display = { ...message };
    delete display.providerMessageId;
    return { ...display, recipients: message.recipients && displayRecipients(message.recipients, message.direction, own) };
  });
  const citations = pendingApproval ? await getApprovalCitations(pendingApproval.proposal) : [];
  const activeMailbox = mailboxConnection ? await getActiveConnectionForMailbox(mailboxConnection) : null;
  const mailUnavailable = !activeMailbox ? "The mailbox that received this ticket is disconnected." : undefined;
  const saveAsDraft = (activeMailbox?.sendMode ?? ticket.mailbox.sendMode) === "draft";
  const running = run.status === "running" || run.status === "queued";
  const latestMessage = ticket.messages.at(-1);
  const requesterAddress = ticket.requesterEmail.toLowerCase();
  const requesterName = ticket.messages.findLast(({ senderEmail, senderName }) =>
    senderEmail.toLowerCase() === requesterAddress && senderName?.trim())?.senderName?.trim()
    || ticket.messages.flatMap(({ recipients }) => recipients
      ? [recipients.from, ...recipients.to, ...recipients.cc, ...recipients.replyTo] : [])
      .findLast((person) => person?.address.toLowerCase() === requesterAddress && person.name?.trim())?.name?.trim();
  const recipientRevision = latestMessage && [latestMessage.id, latestMessage.delivery].join(":");
  const drafted = latestMessage?.direction === "outbound" && latestMessage.delivery === "drafted";
  const waiting = ticket.status === "waiting_on_customer";
  const canDelete = ticket.status === "resolved" || ticket.status === "triaged_out";
  const provider = ticket.mailboxProvider === "microsoft" ? "Outlook" : "Google Workspace";
  const resolveReason = run.replyReason ?? (allowedTicketStatuses(ticket.status).includes("resolved") ? undefined : "Reopen the ticket before resolving it.");
  const transitions = allowedTicketStatuses(ticket.status);
  const triaged = ticket.status === "triaged_out";
  const closed = triaged || ticket.status === "resolved";
  const record = run.record;
  const legacyDecision = !record && timeline.findLast((entry) =>
    entry.kind === "approval" && ["approved", "rejected", "overridden", "taken_over"].includes(entry.status));
  const workId = record ? record.jobId ?? record.id : legacyDecision ? legacyDecision.id : undefined;
  const decisionAt = timeline.find((entry) => entry.id === workId)?.at;
  const workStarted = decisionAt ?? record?.startedAt ?? record?.createdAt;
  const processedReply = workStarted && ticket.messages.findLast((message) =>
    message.direction === "outbound" &&
    (decisionAt ? message.approvalId === workId : !!message.approvalId && message.sentAt >= workStarted));
  const result = run.status === "failed" ? undefined
    : processedReply && processedReply.delivery === "drafted" ? "Draft saved in Outlook."
      : processedReply && processedReply.delivery === "sent" ? "Reply sent."
        : pendingApproval?.kind === "send_email" ? "A reply is ready to check."
          : pendingApproval?.kind === "escalate" || ticket.status === "escalated" ? "This one needs a person."
            : undefined;
  const activeWork = renderedActivity.processing.find(({ id }) => id === ticketId);
  const outcome = !running && !activeWork && workId ? { workId, message: result } : undefined;
  const failure = record?.status === "failed" ? processingFailure(record.error) : undefined;


  const priority = isAdmin ? <PriorityPicker ticketId={ticket.id} currentPriority={ticket.priority} />
    : <TicketPriorityLabel priority={ticket.priority} />;
  const category = isAdmin ? <CategoryPicker ticketId={ticket.id} category={ticket.category} />
    : ticket.category ? CATEGORY_LABELS[ticket.category] : "Uncategorized";
  const assignee = isAdmin ? <AssigneePicker ticketId={ticket.id} currentAssignee={ticket.assignee} currentUserId={viewer.id} />
    : ticket.assignee?.name ?? "Unassigned";

  const details = (
    <div className="min-w-0">
      <section aria-labelledby="ticket-properties" className="mb-2 rounded-lg bg-muted p-3">
        <h2 id="ticket-properties" className="mb-2 font-heading text-base font-extrabold">Properties</h2>
        <dl className="grid grid-cols-[minmax(4.5rem,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-sm [&>dd]:min-w-0 [&>dt]:text-muted-foreground">
          <dt>Ticket number</dt><dd>{ticketReference(ticket.number)}</dd>
          <dt>Status</dt><dd>{isAdmin ? <StatusPicker ticketId={ticket.id} currentStatus={ticket.status} blockedReason={run.replyReason} /> : STATUS_LABELS[ticket.status]}</dd>
          <dt className="md:hidden">Priority</dt><dd className="md:hidden">{ticket.priority || isAdmin ? priority : "No priority"}</dd>
          <dt className="md:hidden">Category</dt><dd className="md:hidden">{category}</dd>
          <dt className="md:hidden">Assignee</dt><dd className="md:hidden">{assignee}</dd>
        </dl>
        <p className="mt-3 break-all text-sm text-muted-foreground md:hidden">
          {ticket.source === "web" ? "Web form" : provider}, {ticket.mailbox.address}
        </p>
      </section>
      <TicketDetailsSection title="Customer">
        <p className="break-all text-sm">{ticket.requesterEmail}</p>
        <h3 className="mt-3 text-sm font-medium">Other tickets from this customer</h3>
        {related.length ? <ul>{related.map(({ id, number, subject }) => (
          <li key={id}><TicketRouteLink ticketId={id} title={subject} className="flex min-h-11 items-center text-sm underline underline-offset-2"><span className="truncate">{ticketReference(number)} {subject}</span></TicketRouteLink></li>
        ))}</ul> : <p className="mt-1 text-[13px] text-muted-foreground">No other tickets.</p>}
      </TicketDetailsSection>
      <TicketDetailsSection title="Mailbox and source">
        <dl className="grid gap-2 text-sm">
          <div><dt className="text-muted-foreground">Mailbox</dt><dd><MailboxBadge mailbox={ticket.mailbox} className="max-w-full" web={ticket.source === "web"} /></dd></div>
          <div><dt className="text-muted-foreground">Source</dt><dd>{ticket.source === "web" ? "Web form" : provider}</dd></div>
        </dl>
      </TicketDetailsSection>
      <TicketDetailsSection title="Activity">
        <RunTimeline entries={timeline} />
        {history.length ? <details className="border-t text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center">Assignment history</summary>
          <ul className="grid gap-2">{history.map((entry) => <li key={entry.id} className="break-words">
            {entry.assignedBy.name} → {entry.assignee?.name ?? "Unassigned"} · <LocalTime at={entry.createdAt} />
            {entry.remark ? <p className="text-muted-foreground">{entry.remark}</p> : null}
          </li>)}</ul>
        </details> : null}
      </TicketDetailsSection>
    </div>
  );

  const dock = (
    <div className="flex min-h-0 min-w-0 flex-col">
      <TicketWorkPanel ticketId={ticket.id} outcome={outcome} failure={failure}
        canRetry={isAdmin && run.retry && settings?.isEnabled === true} />
      {pendingApproval && (
        <ApprovalPanel key={pendingApproval.id} ticketId={ticket.id} approvalId={pendingApproval.id}
          kind={pendingApproval.kind} confidence={pendingApproval.confidence} proposal={approvalProposal(pendingApproval.proposal)}
          citations={citations} saveAsDraft={saveAsDraft} mailbox={ticket.mailbox} requester={ticket.requesterEmail}
          requesterName={requesterName} recipientRevision={recipientRevision}
          mailUnavailable={mailUnavailable} blockedReason={running ? run.replyReason : undefined} />
      )}
      {!pendingApproval && !running && (drafted || waiting) && <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-muted px-4 py-2 text-sm text-muted-foreground md:px-6">
        {drafted ? <><p>Draft is in Outlook. Send it there.</p>
            <a className="inline-flex min-h-11 items-center text-primary underline" href="https://outlook.office.com/mail/drafts/" target="_blank" rel="noreferrer">Open in Outlook</a></>
          : <p>Waiting for the customer</p>}
      </div>}
      <ManualReply recipientRevision={recipientRevision} requester={ticket.requesterEmail} requesterName={requesterName} ticketId={ticket.id} saveAsDraft={saveAsDraft}
        mailbox={ticket.mailbox} mailUnavailable={mailUnavailable} hasMessages={ticket.messages.length > 0}
        hideWhenEmpty={running || !!pendingApproval}
        replyBlocked={run.replyReason} draftingBlocked={run.draftReason} />
    </div>
  );

  return (
    <TicketReaderLayout key={ticket.id} subject={ticket.subject} reference={<CopyTicketReference number={ticket.number} subject={ticket.subject} />} details={details} dock={dock}
      toolbar={<>
        {!closed && <TicketStatusAction ticketId={ticket.id} next="resolved" reason={resolveReason}>Resolve</TicketStatusAction>}
        {isAdmin && transitions.includes("triaged_out") && <TicketStatusAction ticketId={ticket.id} next="triaged_out" reason={run.replyReason}>No reply needed</TicketStatusAction>}
        {isAdmin && ticket.status === "resolved" && transitions.includes("new") && <TicketStatusAction ticketId={ticket.id} next="new" reason={run.replyReason}>Reopen</TicketStatusAction>}
        <TicketActions number={ticket.number} ticketId={ticket.id} viewerId={viewer.id} admin={isAdmin} canDelete={canDelete} retry={run.retry}
          assignedToViewer={viewer.id === ticket.assignee?.id}
          runReason={run.runReason ?? (settings?.isEnabled === false ? "The workflow is disabled." : undefined)} />
      </>}
      properties={<>
        <TicketReaderStatus ticketId={ticket.id} status={ticket.status} />
        <div role="group" aria-label="Ticket properties" className="hidden min-w-0 flex-wrap items-center gap-2 text-sm md:flex [&_button]:w-auto [&_button]:max-w-48 [&_select]:w-auto">
          {priority}{category}{assignee}
        </div>
      </>}
    >
      <RenderedTicketVersion id={ticketId} version={renderedActivity.version} />
      {triaged && <Alert className="mb-5 flex flex-wrap items-center justify-between gap-2 bg-muted">
        <AlertTitle>No reply needed</AlertTitle>
        {isAdmin && transitions.includes("new") && <TicketStatusAction ticketId={ticket.id} next="new" reason={run.replyReason}>Treat as a ticket</TicketStatusAction>}
      </Alert>}
      <section aria-labelledby="conversation" className="min-w-0">
        <h2 id="conversation" className="sr-only">Conversation</h2>
        <MessageList key={ticket.id} ticketId={ticket.id} messages={messages} canBackfill={canBackfill}
          customer={ticket.requesterEmail} mailboxAddress={ticket.mailbox.address} />
      </section>
    </TicketReaderLayout>
  );
}
