import { cache } from "react";
import { and, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { tickets } from "@/lib/db/schema";
import { deriveProcessingStep, type TicketActivity, type TicketProcessing } from "./activity";
import { visibilityFilter, type TicketViewer } from "./queries";

type ProcessingEvidence = {
  id: string;
  workId: string;
  status: TicketProcessing["status"];
  startedAt: number;
  agent: string | null;
  decision: string | null;
  kind: string | null;
  draft: boolean;
};

export async function getTicketActivity(viewer: TicketViewer): Promise<TicketActivity> {
  const visible = and(visibilityFilter(viewer), viewer.role === "admin" ? undefined : ne(tickets.status, "triaged_out"));
  // Row identities and transaction revisions catch inserts, updates and deletes
  // even when an update leaves application timestamps untouched.
  const [snapshot] = await db.execute<{
    version: string;
    evidence: ProcessingEvidence[];
    mailboxChecks: TicketActivity["mailboxChecks"];
  }>(sql`
    with visible as materialized (
      select id, xmin, mailbox_connection_id, assigned_to_user_id
      from tickets where ${visible ?? sql`true`}
    ), messages as materialized (
      select m.id, m.xmin from ticket_messages m join visible v on v.id = m.ticket_id
    ), assignments as materialized (
      select a.id, a.xmin, a.assigned_by_user_id, a.assigned_to_user_id
      from ticket_assignments a join visible v on v.id = a.ticket_id
    ), mailbox_ids as (
      select mailbox_connection_id as id from visible
      union
      select active.id from visible v
      join mailbox_connections original on original.id = v.mailbox_connection_id
      join mailbox_connections active on active.provider = original.provider
        and lower(active.mailbox_address) = lower(original.mailbox_address) and active.status = 'active'
    ), visible_mailboxes as materialized (
      select id, mailbox_address, status, send_mode, last_polled_at, auth_mode, delegated_via
      from mailbox_connections where ${viewer.role === "admin"} or id in (select id from mailbox_ids)
    ), revisions as (
      select 't' as kind, id::text, xmin::text as revision from visible
      union all select 'm', id::text, xmin::text from messages
      union all select 'a', a.id::text, a.xmin::text from attachments a join messages m on m.id = a.ticket_message_id
      union all select 'p', a.id::text, a.xmin::text from ticket_approvals a join visible v on v.id = a.ticket_id
      union all select 's', a.id::text, a.xmin::text from ticket_send_attempts a join visible v on v.id = a.ticket_id
      union all select 'r', r.id::text, r.xmin::text from workflow_runs r join visible v on v.id = r.ticket_id
      union all select 'h', id::text, xmin::text from assignments
      union all select 'u', u.id, u.name from "user" u
        where exists (select 1 from visible v where v.assigned_to_user_id = u.id)
          or exists (select 1 from assignments a where u.id in (a.assigned_to_user_id, a.assigned_by_user_id))
      union all select 'b', b.id::text,
        jsonb_build_array(b.mailbox_address, b.status, b.send_mode, b.auth_mode, b.delegated_via)::text
        from visible_mailboxes b
      union all select 'w', w.id::text, w.is_enabled::text from workflow_settings w where ${viewer.role === "admin"}
    ), work as (
      select r.ticket_id, coalesce(r.job_id, r.id) as work_id, r.status::text,
        r.started_at, r.created_at, 'ticket:' || r.ticket_id || ':inbound:' || r.inbound_message_id as thread_id
        from workflow_runs r join visible v on v.id = r.ticket_id where r.status in ('queued', 'running')
      union all
      (select distinct on (a.ticket_id) a.ticket_id, a.id, 'running', a.decided_at, a.created_at, a.graph_thread_id
        from ticket_approvals a join visible v on v.id = a.ticket_id
        where a.status = 'decided' and a.auto_approved_reason is null and not exists (
          select 1 from workflow_runs r where r.ticket_id = a.ticket_id and r.status in ('queued', 'running')
        )
        order by a.ticket_id, a.decided_at desc nulls last, a.id desc)
    ), evidence as (
      select v.id, work.work_id as "workId", work.status,
        (extract(epoch from coalesce(
          case when decision.resumed then decision.decided_at end, work.created_at
        )) * 1000)::float8 as "startedAt",
        call.key as agent, decision.decision, decision.kind,
        coalesce(active.send_mode, original.send_mode) = 'draft' as draft
      from work join visible v on v.id = work.ticket_id
      join mailbox_connections original on original.id = v.mailbox_connection_id
      left join mailbox_connections active on active.provider = original.provider
        and lower(active.mailbox_address) = lower(original.mailbox_address) and active.status = 'active'
      left join lateral (
        select a.decided_at, a.decision, a.kind, a.id = work.work_id as resumed from ticket_approvals a
        where a.ticket_id = v.id and a.graph_thread_id = work.thread_id
          and (a.id = work.work_id or (a.auto_approved_reason is not null and a.decided_at >= work.started_at))
        order by (a.id = work.work_id) desc, a.decided_at desc nulls last, a.id desc limit 1
      ) decision on true
      left join lateral (
        select agent.key from llm_logs l join agents agent on agent.id = l.agent_id
        where l.ticket_id = v.id and l.graph_thread_id = work.thread_id
          and l.created_at >= coalesce(decision.decided_at, work.started_at)
          and agent.key <> 'manual_writer'
        order by l.created_at desc, l.id desc limit 1
      ) call on true
    )
    select
      (select md5(concat(count(*), ':', bit_xor(hashtextextended(jsonb_build_array(kind, id, revision)::text, 0)))) from revisions) as version,
      (select coalesce(jsonb_agg(to_jsonb(evidence)), '[]'::jsonb) from evidence) as evidence,
      (select coalesce(jsonb_object_agg(id, last_polled_at), '{}'::jsonb) from visible_mailboxes) as "mailboxChecks"
  `);
  return {
    version: snapshot.version,
    mailboxChecks: snapshot.mailboxChecks,
    processing: snapshot.evidence.map(({ id, workId, status, startedAt, ...facts }) => ({
      id, workId, status, startedAt, step: deriveProcessingStep({ status, ...facts }),
    })),
  };
}

// Capture the baseline before loading content so a write during rendering
// remains detectable on the first poll.
export const getRenderedTicketActivity = cache((id: string, role: TicketViewer["role"]) =>
  getTicketActivity({ id, role }));
