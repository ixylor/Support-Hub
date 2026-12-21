import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  Activity,
  Archive,
  Bot,
  CheckCircle2,
  Clock3,
  Inbox,
  ShieldCheck,
  Workflow,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { PageHeader } from "@/components/dashboard/page-header";
import { ResponsiveList } from "@/components/dashboard/responsive-list";
import { AnalyticsRange } from "./analytics-range";
import { auth } from "@/lib/auth/server";
import { getAnalyticsSnapshot, type AnalyticsSnapshot } from "@/lib/analytics/queries";
import { STATUS_DOT_COLORS, STATUS_LABELS } from "@/lib/tickets/labels";

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function MetricCard({ label, value, description }: { label: string; value: string; description: string }) {
  return (
    <div className="min-w-0 rounded-md border bg-card p-3 sm:p-4">
      <p className="text-[13px] text-muted-foreground">{label}</p>
      <p className="mt-2 break-words text-xl font-semibold tabular-nums">{value}</p>
      <p className="mt-1 text-[13px] text-muted-foreground">{description}</p>
    </div>
  );
}

function TicketHealth({ snapshot }: { snapshot: AnalyticsSnapshot }) {
  const maxCount = Math.max(...snapshot.ticketStatuses.map((item) => item.count), 1);

  return (
    <Card size="sm" className="min-w-0 rounded-md">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2"><Inbox className="size-4 text-primary" /> Ticket health</CardTitle>
        <CardDescription>Where conversations are in the support workflow.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {snapshot.ticketStatuses.length === 0 ? (
          <Empty className="min-h-36 p-4">
            <EmptyHeader>
              <EmptyTitle>No ticket activity yet</EmptyTitle>
              <EmptyDescription>Tickets will appear here when the mailbox is connected.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          snapshot.ticketStatuses.map(({ status, count }) => (
            <div key={status} className="space-y-2">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="flex min-w-0 items-center gap-2">
                  <span className={`size-2 rounded-full ${STATUS_DOT_COLORS[status]}`} aria-hidden="true" />
                  <span className="truncate">{STATUS_LABELS[status]}</span>
                </span>
                <span className="font-medium tabular-nums">{formatNumber(count)}</span>
              </div>
              <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label={`${STATUS_LABELS[status]} tickets`}
                aria-valuemin={0}
                aria-valuemax={maxCount}
                aria-valuenow={count}
              >
                <div
                  className={`h-full rounded-full ${STATUS_DOT_COLORS[status]}`}
                  style={{ width: `${(count / maxCount) * 100}%` }}
                />
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

function ApprovalOverview({ snapshot }: { snapshot: AnalyticsSnapshot }) {
  const { approvalTotals } = snapshot;

  return (
    <Card size="sm" className="min-w-0 rounded-md">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4 text-primary" /> Approval control</CardTitle>
        <CardDescription>Human review and automated decision outcomes.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="text-xs text-muted-foreground">Approval rate</p>
            <p className="mt-2 text-xl font-semibold tabular-nums">
              {approvalTotals.approvalRate === null ? "—" : `${approvalTotals.approvalRate}%`}
            </p>
          </div>
          <Badge variant={approvalTotals.pending > 0 ? "outline" : "secondary"} className={approvalTotals.pending > 0 ? "text-muted-foreground" : undefined}>
            <Clock3 /> {formatNumber(approvalTotals.pending)} pending
          </Badge>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <DecisionStat label="Approved" value={approvalTotals.approved} icon={CheckCircle2} className="text-success" />
          <DecisionStat label="Rejected" value={approvalTotals.rejected} icon={XCircle} className="text-destructive" />
          <DecisionStat label="Superseded" value={approvalTotals.superseded} icon={Archive} className="text-muted-foreground" />
          <DecisionStat label="Total" value={approvalTotals.total} icon={Activity} className="text-primary" />
        </div>
      </CardContent>
    </Card>
  );
}

function DecisionStat({
  label,
  value,
  icon: Icon,
  className,
}: {
  label: string;
  value: number;
  icon: typeof CheckCircle2;
  className: string;
}) {
  return (
    <div className="rounded-lg border bg-muted/30 p-3">
      <Icon className={`mb-2 size-4 ${className}`} />
      <p className="text-lg font-semibold tabular-nums">{formatNumber(value)}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

function WorkflowTable({ snapshot }: { snapshot: AnalyticsSnapshot }) {
  return (
    <Card size="sm" className="min-w-0 rounded-md">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2"><Workflow className="size-4 text-primary" /> Workflow throughput</CardTitle>
        <CardDescription>Model calls recorded by workflow agent.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {snapshot.workflowAgents.length === 0 ? (
          <Empty className="min-h-40 p-5">
            <EmptyHeader>
              <EmptyTitle>No workflow runs yet</EmptyTitle>
              <EmptyDescription>Workflow activity will be summarized after the first ticket run.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ResponsiveList columns={[{ name: "Agent" }, { name: "Runs", width: "16%" }, { name: "Last run", width: "34%" }]}
            rows={snapshot.workflowAgents.map((agent) => {
              const lastRun = agent.lastRunAt ? dateFormatter.format(agent.lastRunAt) : "No runs";
              const title = <span title={agent.name}>{agent.name}</span>;
              const calls = formatNumber(agent.calls);
              return { id: agent.id ?? agent.name, title, meta: calls + " runs · " + lastRun,
                cells: [title, <span key="count" className="tabular-nums">{calls}</span>, <span key="date" title={lastRun}>{lastRun}</span>] };
            })}
          />
        )}
      </CardContent>
    </Card>
  );
}

function RecentActivity({ snapshot }: { snapshot: AnalyticsSnapshot }) {
  return (
    <Card size="sm" className="min-w-0 rounded-md">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2"><Activity className="size-4 text-primary" /> Recent activity</CardTitle>
        <CardDescription>The latest workflow and approval events.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {snapshot.recentActivity.length === 0 ? (
          <Empty className="min-h-40 p-5">
            <EmptyHeader>
              <EmptyTitle>No activity yet</EmptyTitle>
              <EmptyDescription>New workflow events will show up here.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="divide-y">
            {snapshot.recentActivity.map((activity) => (
              <div key={activity.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
                  {activity.kind === "workflow" ? <Bot className="size-4 text-primary" /> : <ShieldCheck className="size-4 text-warning" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className="text-sm font-medium">{activity.label}</p>
                    <Badge variant="secondary">{activity.kind}</Badge>
                  </div>
                  <p className="mt-1 text-xs capitalize text-muted-foreground">{activity.detail}</p>
                </div>
                <time className="ml-11 w-full text-xs md:ml-0 md:w-auto md:text-right text-muted-foreground" dateTime={activity.at.toISOString()}>
                  {dateFormatter.format(activity.at)}
                </time>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session || (session.user as { role?: string }).role !== "admin") {
    redirect("/dashboard");
  }

  const { range } = await searchParams;
  const days = range === "7" ? 7 : range === "30" ? 30 : range === "90" ? 90 : null;
  const snapshot = await getAnalyticsSnapshot(days ?? undefined);
  const { ticketTotals, messageTotals, approvalTotals } = snapshot;

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 [&>header]:mb-0">
      <PageHeader title="Analytics" description="Review support volume, decisions, and workflow activity."
        action={<AnalyticsRange value={days ? String(days) : "all"} />} />
      <section className="grid grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3" aria-label="Key metrics">
        <MetricCard label="Tickets" value={formatNumber(ticketTotals.total)} description={formatNumber(ticketTotals.open) + " currently active"} />
        <MetricCard label="Messages" value={formatNumber(messageTotals.total)} description={formatNumber(messageTotals.inbound) + " inbound · " + formatNumber(messageTotals.outbound) + " outbound"} />
        <MetricCard label="Needs review" value={formatNumber(ticketTotals.pendingReview)} description="Tickets awaiting a decision" />
        <MetricCard label="Approval rate" value={approvalTotals.approvalRate === null ? "—" : approvalTotals.approvalRate + "%"} description={formatNumber(approvalTotals.decided) + " decisions"} />
      </section>

      <section className="grid gap-5">
        <TicketHealth snapshot={snapshot} />
        <ApprovalOverview snapshot={snapshot} />
      </section>

      <section className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <WorkflowTable snapshot={snapshot} />
        <RecentActivity snapshot={snapshot} />
      </section>

    </div>
  );
}
