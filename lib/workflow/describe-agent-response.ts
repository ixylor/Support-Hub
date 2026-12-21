// Turns a stored agent response (structured JSON) into a readable timeline
// line. Shapes are recognised by their fields rather than by agent name,
// because agent names are editable in settings.

export interface AgentResponseSummary {
  outcome?: string;
  detail: string;
}

const CATEGORY_LABELS: Record<string, string> = {
  billing: "Billing",
  technical: "Technical",
  general: "General",
  other: "Other",
};

const PRIORITY_LABELS: Record<string, string> = {
  low: "Low priority",
  medium: "Medium priority",
  high: "High priority",
  urgent: "Urgent",
};

const ROUTE_LABELS: Record<string, string> = {
  answer: "Answer from the knowledge base",
  need_info: "Ask the customer for more details",
  escalate: "Escalate to a person",
};

function confidenceLabel(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const percent = Math.round(Math.min(Math.max(value, 0), 1) * 100);
  return `${percent}% confident`;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function join(parts: Array<string | undefined>): string {
  return parts.filter((part): part is string => Boolean(part)).join(" · ");
}

function parse(response: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(response);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

export function describeAgentResponse(response: string): AgentResponseSummary {
  const data = parse(response);
  if (!data) return { detail: response };

  if (typeof data.isGenuine === "boolean") {
    return {
      outcome: join([
        data.isGenuine ? "Genuine request" : "Not a genuine request",
        CATEGORY_LABELS[text(data.category)] ?? (text(data.category) || undefined),
        PRIORITY_LABELS[text(data.priority)] ?? (text(data.priority) || undefined),
        confidenceLabel(data.confidence),
      ]),
      detail: text(data.reason),
    };
  }

  if (typeof data.action === "string") {
    return {
      outcome: join([ROUTE_LABELS[data.action] ?? data.action, confidenceLabel(data.confidence)]),
      detail: text(data.reason),
    };
  }

  if (typeof data.body === "string") {
    const cited = Array.isArray(data.citedChunkIds) ? data.citedChunkIds.length : undefined;
    const sources = cited === undefined
      ? undefined
      : cited === 0 ? "No knowledge base sources" : `${cited} knowledge base source${cited === 1 ? "" : "s"}`;
    return {
      outcome: join([cited === undefined ? "Wrote a message" : "Drafted a reply", sources, confidenceLabel(data.confidence)]),
      detail: text(data.body),
    };
  }

  return { detail: response };
}
