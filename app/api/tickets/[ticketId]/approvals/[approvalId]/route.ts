import { validateReplyRecipients } from "@/lib/mail/recipients";
import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { fromDrizzle } from "pg-boss";
import { db } from "@/lib/db/client";
import { workflowRuns } from "@/lib/db/schema";
import { normalizeMailText } from "@/lib/mail/html-to-text";
import { MAX_REPLY_TEXT, replyDocumentHasText, replyDocumentToHtml, replyDocumentToText, validateReplyDocument } from "@/lib/mail/reply-document";
import { lockTicket } from "@/lib/tickets/locks";
import { getActiveRun } from "@/lib/workflow/run-availability";
import { auth } from "@/lib/auth/server";
import { enqueue } from "@/lib/jobs/boss";
import { drainAfterResponse } from "@/lib/jobs/after-response";
import { QUEUES } from "@/lib/jobs/queues";
import {
  ApprovalAlreadyDecidedError,
  decideApproval,
  getApprovalForTicket,
  type ApprovalDecision,
  type Verdict,
} from "@/lib/workflow/approvals";
import { canDecideApproval } from "@/lib/workflow/permissions";

const DECISIONS: ApprovalDecision[] = [
  "approve",
  "edit",
  "reject_feedback",
  "override",
  "take_over",
];

function badRequest(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 400 });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ ticketId: string; approvalId: string }> }
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return NextResponse.json({ error: "Sign in to decide an approval." }, { status: 401 });
  }

  const { ticketId, approvalId } = await params;
  const viewer = session.user as { id: string; role: string };
  if (!(await canDecideApproval(ticketId, viewer))) {
    return NextResponse.json(
      { error: "You can only decide approvals on tickets assigned to you." },
      { status: 403 }
    );
  }

  const approval = await getApprovalForTicket(ticketId, approvalId);
  if (!approval) {
    return NextResponse.json({ error: "Approval not found." }, { status: 404 });
  }
  if (approval.status !== "pending") {
    return NextResponse.json(
      {
        error:
          approval.status === "decided"
            ? "This approval has already been decided."
            : "This approval is no longer pending.",
        code: "approval_not_pending",
      },
      { status: 409 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest("Request body must be valid JSON.");
  }

  const { decision, editedBody, document, feedback, overrideAction, recipients: recipientInput } = (body ?? {}) as Record<
    string,
    unknown
  >;

  if (typeof decision !== "string" || !DECISIONS.includes(decision as ApprovalDecision)) {
    return badRequest(`decision must be one of: ${DECISIONS.join(", ")}`);
  }
  if (approval.kind === "send_email" && decision === "override") {
    return badRequest("Choose approve, edit, reject, or take over for a reply review.");
  }
  const editedDocument = document === undefined ? null : validateReplyDocument(document);
  if (document !== undefined && (!editedDocument || decision !== "edit" || approval.kind !== "send_email")) {
    return badRequest("Invalid reply document.");
  }
  const editedText = editedDocument ? replyDocumentToText(editedDocument)
    : typeof editedBody === "string" ? normalizeMailText(editedBody) : "";
  if (decision === "edit" && (!editedText || (editedDocument && !replyDocumentHasText(editedDocument)))) {
    return badRequest("An edit requires the edited text.");
  }
  if (decision === "edit" && editedText.length > MAX_REPLY_TEXT) return badRequest("Reply is too long.");
  if (
    decision === "reject_feedback" &&
    (typeof feedback !== "string" || feedback.trim() === "")
  ) {
    return badRequest("A rejection requires a note saying what was wrong.");
  }
  if (
    decision === "override" &&
    (typeof overrideAction !== "string" || overrideAction.trim() === "")
  ) {
    return badRequest("An override requires an action.");
  }

  const recipients = validateReplyRecipients(recipientInput);
  if (recipientInput !== undefined && (!recipients || approval.kind !== "send_email" || (decision !== "approve" && decision !== "edit"))) {
    return badRequest("Enter valid recipients and at least one To address.");
  }
  const verdict: Verdict = {
    decision: decision as ApprovalDecision,
    editedBody: editedText || null,
    ...(recipients && { recipients }),
    ...(editedDocument && { editedBodyHtml: replyDocumentToHtml(editedDocument) }),
    feedback: typeof feedback === "string" && feedback.trim() !== "" ? feedback : null,
    overrideAction:
      typeof overrideAction === "string" && overrideAction.trim() !== ""
        ? overrideAction
        : null,
  };

  try {
    const conflict = await db.transaction(async (tx) => {
      const ticket = await lockTicket(tx, ticketId);
      if (!ticket || (viewer.role !== "admin" && ticket.assignedToUserId !== viewer.id)) {
        return NextResponse.json({ error: "You can only decide approvals on tickets assigned to you." }, { status: 403 });
      }
      const run = await getActiveRun(ticketId, tx);
      if (run && run.status !== "waiting_review") {
        return NextResponse.json({ error: "The workflow is still preparing this review." }, { status: 409 });
      }
      await decideApproval(approvalId, verdict, viewer.id, tx);
      if (run) {
        await tx.update(workflowRuns).set({ status: "running", jobId: approvalId }).where(eq(workflowRuns.id, run.id));
      }
      await enqueue(QUEUES.workflowResume, { approvalId }, fromDrizzle(tx, sql), {
        id: approvalId, singletonKey: approvalId,
      });

    });
    if (conflict) return conflict;
  } catch (error) {
    if (error instanceof ApprovalAlreadyDecidedError) {
      // Another request won after our read. Do not enqueue here: this request
      // did not create a new decision, and replaying the same approval can
      // re-run downstream workflow work after an email has already been sent.
      return NextResponse.json(
        { error: error.message, code: "approval_not_pending" },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "Could not record the decision. Try again." }, { status: 503 });
  }

  drainAfterResponse();
  return NextResponse.json({ ok: true });
}
