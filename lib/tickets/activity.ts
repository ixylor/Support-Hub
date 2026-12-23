export type ProcessingStep = "reading" | "choosing" | "writing" | "sending" | "saving";

export const PROCESSING_STEPS: Record<ProcessingStep, string> = {
  reading: "Reading the email",
  choosing: "Choosing how to handle it",
  writing: "Writing a reply",
  sending: "Sending the reply",
  saving: "Saving the draft",
};

export type TicketProcessing = {
  id: string;
  workId: string;
  status: "queued" | "running";
  step: ProcessingStep | null;
  startedAt: number;
};

export type TicketActivity = {
  version: string;
  processing: TicketProcessing[];
  mailboxChecks: Record<string, string | null>;
};

export function deriveProcessingStep({
  status, agent, decision, kind, draft,
}: {
  status: TicketProcessing["status"];
  agent: string | null;
  decision: string | null;
  kind: string | null;
  draft: boolean;
}): ProcessingStep | null {
  if (status === "queued") return null;
  if (decision === "take_over") return null;
  if (kind === "send_email" && (decision === "approve" || decision === "edit")) return draft ? "saving" : "sending";
  if (agent === "router" || agent === "drafter" || agent === "info_requester") return "writing";
  if (agent === "triage") return "choosing";
  if (!agent && decision === "reject_feedback") return "writing";
  return decision ? null : "reading";
}

export function decisionStep(decision: string, kind: string, draft: boolean): ProcessingStep | null {
  if (kind === "send_email" && (decision === "approve" || decision === "edit")) return draft ? "saving" : "sending";
  if (decision === "reject_feedback") return "writing";
  return null;
}

export function processingFailure(reason: string | null): string {
  const line = reason?.split(/\r?\n/, 1)[0].trim().replace(/^Sending the reply for ticket [\w-]+ failed:\s*/i, "");
  if (!line) return "Processing stopped before it finished.";
  if (/exhausted its attempts/i.test(line)) return "Processing stopped after several attempts.";
  if (/failed query|\b(?:insert into|update .* set|select .* from)\b/i.test(line)) return "Could not save the latest changes.";
  if (/has no resolvable mailbox connection/i.test(line)) return "The mailbox could not be found.";
  if (/sendNode reached/i.test(line)) return "There was no reply to send.";
  return line[0].toUpperCase() + line.slice(1, 280);
}
