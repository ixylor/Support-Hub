import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/server";
import { drainAfterResponse } from "@/lib/jobs/after-response";
import { claimWorkflowRun } from "@/lib/workflow/claim-run";
import { RUN_REASONS } from "@/lib/workflow/run-availability";
import { getWorkflowSettings } from "@/lib/workflow/settings";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ ticketId: string }> }
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || (session.user as { role: string }).role !== "admin") {
    return NextResponse.json({ error: "Only admins can run the workflow." }, { status: 403 });
  }

  const { ticketId } = await params;
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(ticketId)) {
    return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
  }

  const input = await request.json().catch(() => null) as { action?: unknown } | null;
  if (input?.action !== undefined && input.action !== "retry") {
    return NextResponse.json({ error: "Invalid workflow action." }, { status: 400 });
  }
  try {
    if (!(await getWorkflowSettings()).isEnabled) {
      return NextResponse.json({ error: "The workflow is disabled." }, { status: 409 });
    }
    const result = await claimWorkflowRun(ticketId, input?.action === "retry" ? "retry" : "manual");
    if (result.code === "not_found") {
      return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
    }
    if (result.code !== "claimed") {
      return NextResponse.json({ error: RUN_REASONS[result.code], code: result.code }, { status: 409 });
    }
    drainAfterResponse();
    return NextResponse.json({ ok: true, runId: result.run.id, workId: result.run.jobId ?? result.run.id });
  } catch {
    return NextResponse.json({ error: "Could not queue the workflow. Try again." }, { status: 503 });
  }
}
