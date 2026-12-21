import { describe, expect, it } from "vitest";
import { describeAgentResponse } from "./describe-agent-response";

describe("describeAgentResponse", () => {
  it("summarises a triage result", () => {
    expect(describeAgentResponse(JSON.stringify({
      isGenuine: true,
      reason: "The sender describes a specific technical issue.",
      category: "technical",
      priority: "high",
      confidence: 0.95,
    }))).toEqual({
      outcome: "Genuine request · Technical · High priority · 95% confident",
      detail: "The sender describes a specific technical issue.",
    });
  });

  it("summarises a routing decision", () => {
    expect(describeAgentResponse(JSON.stringify({ action: "need_info", reason: "Missing the account email.", confidence: 0.7 })))
      .toEqual({ outcome: "Ask the customer for more details · 70% confident", detail: "Missing the account email." });
  });

  it("summarises a drafted reply with its sources", () => {
    expect(describeAgentResponse(JSON.stringify({ body: "Hello,\n\nTry Chrome.", citedChunkIds: ["a", "b"], confidence: 0.884 })))
      .toEqual({ outcome: "Drafted a reply · 2 knowledge base sources · 88% confident", detail: "Hello,\n\nTry Chrome." });
  });

  it("summarises a question or manual draft", () => {
    expect(describeAgentResponse(JSON.stringify({ body: "Which browser do you use?", confidence: 0.8 })))
      .toEqual({ outcome: "Wrote a message · 80% confident", detail: "Which browser do you use?" });
  });

  it("keeps plain text and unknown shapes as they are", () => {
    expect(describeAgentResponse("plain answer")).toEqual({ detail: "plain answer" });
    expect(describeAgentResponse("{\"other\":1}")).toEqual({ detail: "{\"other\":1}" });
  });
});
