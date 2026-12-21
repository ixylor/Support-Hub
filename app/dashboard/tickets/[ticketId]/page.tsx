import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { getTicketWithMessages, listTicketAssignments, type TicketViewer } from "@/lib/tickets/queries";
import { CATEGORY_LABELS, PRIORITY_LABELS, PRIORITY_VARIANTS } from "@/lib/tickets/labels";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getPendingApproval } from "@/lib/workflow/approvals";
import { getApprovalCitations, getRunTimeline } from "@/lib/workflow/timeline";
import { getTicketRunAvailability } from "@/lib/workflow/run-availability";
import { getWorkflowSettings } from "@/lib/workflow/settings";
import { getActiveConnectionForMailbox, getMailboxConnection } from "@/lib/mailbox/connection";
import { ApprovalPanel, type ApprovalProposal } from "./approval-panel";
import { MessageList } from "./message-list";
import { AssignDialog } from "./assign-dialog";
import { RunTimeline } from "./run-timeline";
import { RunWorkflowButton } from "./run-workflow-button";
import { ManualReply } from "./manual-reply";
import { DeleteTicket } from "./delete-ticket";
import { PriorityPicker, StatusPicker } from "../ticket-pickers";
import { LocalTime } from "../local-time";
import { LiveTicketRefresh } from "./live-ticket-refresh";
import { TicketTabs } from "./ticket-tabs";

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

  const [history, pendingApproval, timeline, mailbox, run, settings] = await Promise.all([
    listTicketAssignments(ticket.id),
    getPendingApproval(ticket.id),
    getRunTimeline(ticket.id),
    getMailboxConnection(ticket.mailboxConnectionId),
    getTicketRunAvailability(ticket.id),
    isAdmin ? getWorkflowSettings() : null,
  ]);
  const [activeMailbox, citations] = await Promise.all([
    mailbox && getActiveConnectionForMailbox(mailbox),
    pendingApproval ? getApprovalCitations(pendingApproval.proposal) : [],
  ]);
  const mailboxAddress = activeMailbox?.mailboxAddress ?? mailbox?.mailboxAddress;
  const mailUnavailable = !activeMailbox ? "The mailbox that received this ticket is disconnected." : undefined;
  const saveAsDraft = (activeMailbox ?? mailbox)?.sendMode === "draft";

  return (
    <div className="mx-auto min-w-0 max-w-5xl [&_[data-slot=button]]:normal-case [&_[data-slot=button]]:tracking-normal">
      <LiveTicketRefresh />
      <Link href="/dashboard/tickets" className="text-sm text-muted-foreground hover:underline">
        &larr; Back to tickets
      </Link>
      <header className="mb-5 mt-3 space-y-3">
        <h1 className="break-words text-xl font-semibold">{ticket.subject}</h1>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
          <span className="break-all">From {ticket.requesterEmail}</span>
          {mailboxAddress ? <span className="break-all">To {mailboxAddress}</span> : null}
          <div className="flex flex-wrap items-center gap-3">
            <StatusPicker ticketId={ticket.id} currentStatus={ticket.status} isAdmin={isAdmin} />
            {ticket.category ? <Badge variant="outline" className="rounded bg-muted px-2 py-0.5 normal-case tracking-normal">{CATEGORY_LABELS[ticket.category]}</Badge> : null}
            {isAdmin ? <PriorityPicker ticketId={ticket.id} currentPriority={ticket.priority} /> : ticket.priority ? (
              <Badge variant={PRIORITY_VARIANTS[ticket.priority]} className="normal-case tracking-normal">{PRIORITY_LABELS[ticket.priority]}</Badge>
            ) : null}
          </div>
        </div>
      </header>

      {pendingApproval && run.status !== "running" ? (
        <ApprovalPanel
          key={pendingApproval.id}
          ticketId={ticket.id}
          approvalId={pendingApproval.id}
          kind={pendingApproval.kind}
          confidence={pendingApproval.confidence}
          proposal={approvalProposal(pendingApproval.proposal)}
          citations={citations}
          saveAsDraft={saveAsDraft}
          mailboxAddress={mailboxAddress}
          mailUnavailable={mailUnavailable}
        />
      ) : null}

      <TicketTabs
        messageCount={ticket.messages.length}
        activityCount={timeline.length}
        conversation={(
          <>
            <MessageList messages={ticket.messages} />
            <ManualReply ticketId={ticket.id} saveAsDraft={saveAsDraft}
              mailboxAddress={mailboxAddress} mailUnavailable={mailUnavailable} hasMessages={ticket.messages.length > 0}
              replyBlocked={run.replyReason} draftingBlocked={run.draftReason} />
          </>
        )}
        activity={<RunTimeline entries={timeline} />}
        details={(
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <Card size="sm">
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle>Ownership</CardTitle>
                {isAdmin ? (
                  <AssignDialog ticketId={ticket.id} currentAssignee={ticket.assignee}
                    currentPriority={ticket.priority} currentUserId={viewer.id} />
                ) : null}
              </CardHeader>
              <CardContent className="space-y-4">
                <dl className="grid gap-3 text-sm">
                  <div><dt className="text-muted-foreground">Assigned agent</dt><dd>{ticket.assignee?.name ?? "Unassigned"}</dd></div>
                  <div><dt className="text-muted-foreground">Requester</dt><dd className="break-all">{ticket.requesterEmail}</dd></div>
                  <div><dt className="text-muted-foreground">Mailbox</dt><dd className="break-all">{mailboxAddress ?? "Unavailable"}</dd></div>
                </dl>
                <div className="space-y-2 border-t pt-3">
                  <h3 className="text-sm font-medium">Assignment history</h3>
                  {history.length === 0 ? <p className="text-xs text-muted-foreground">No assignment changes yet.</p> : (
                    <ol className="space-y-3">
                      {history.map((entry) => (
                        <li key={entry.id} className="border-l-2 pl-3 text-sm">
                          <p>{entry.assignedBy.name} {entry.assignee
                            ? `assigned this to ${entry.assignee.id === entry.assignedBy.id ? "themselves" : entry.assignee.name}`
                            : "unassigned this ticket"}{entry.priority ? ` with ${PRIORITY_LABELS[entry.priority].toLowerCase()} priority` : ""}</p>
                          {entry.remark ? <p className="break-words text-muted-foreground">{entry.remark}</p> : null}
                          <span className="text-xs text-muted-foreground"><LocalTime at={entry.createdAt} /></span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </CardContent>
            </Card>
            {isAdmin ? (
              <Card size="sm">
                <CardHeader><CardTitle>Workflow control</CardTitle></CardHeader>
                <CardContent className="space-y-4">
                  <RunWorkflowButton ticketId={ticket.id}
                    retry={run.retry} reason={run.runReason ?? (settings?.isEnabled === false ? "The workflow is disabled." : undefined)} />
                  {ticket.status === "resolved" || ticket.status === "triaged_out" ? <DeleteTicket ticketId={ticket.id} /> : null}
                </CardContent>
              </Card>
            ) : null}
          </div>
        )}
      />
    </div>
  );
}
