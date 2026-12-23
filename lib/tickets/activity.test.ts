import { describe, expect, it } from "vitest";
import { decisionStep, deriveProcessingStep, processingFailure } from "./activity";

const initial = { status: "running", agent: null, decision: null, kind: null, draft: false } as const;

describe("ticket processing steps", () => {
  it("shows the step after the last completed call", () => {
    expect(deriveProcessingStep({ ...initial, status: "queued" })).toBeNull();
    expect(deriveProcessingStep(initial)).toBe("reading");
    expect(deriveProcessingStep({ ...initial, agent: "triage" })).toBe("choosing");
    expect(deriveProcessingStep({ ...initial, agent: "router" })).toBe("writing");
    expect(deriveProcessingStep({ ...initial, agent: "info_requester" })).toBe("writing");
    expect(deriveProcessingStep({ ...initial, agent: "drafter" })).toBe("writing");
  });

  it("uses a send decision and the mailbox mode", () => {
    const verdict = { ...initial, kind: "send_email" };
    expect(deriveProcessingStep({ ...verdict, decision: "approve" })).toBe("sending");
    expect(deriveProcessingStep({ ...verdict, decision: "edit", draft: true })).toBe("saving");
    expect(deriveProcessingStep({ ...verdict, decision: "take_over" })).toBeNull();
    expect(deriveProcessingStep({ ...verdict, decision: "reject_feedback" })).toBe("writing");
    expect(deriveProcessingStep({ ...verdict, decision: "reject_feedback", agent: "drafter" })).toBe("writing");
    expect(deriveProcessingStep({ ...initial, kind: "close", decision: "approve" })).toBeNull();
  });

  it("starts feedback and sending optimistically", () => {
    expect(decisionStep("reject_feedback", "send_email", false)).toBe("writing");
    expect(decisionStep("approve", "send_email", true)).toBe("saving");
    expect(decisionStep("take_over", "send_email", true)).toBeNull();
  });

  it("keeps the reason and removes internal details from recorded failures", () => {
    expect(processingFailure("The workflow job exhausted its attempts.")).toBe("Processing stopped after several attempts.");
    expect(processingFailure("Sending the reply for ticket a1-b2 failed: the mailbox timed out.\nStack trace"))
      .toBe("The mailbox timed out.");
  });
});
