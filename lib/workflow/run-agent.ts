import { db } from "@/lib/db/client";
import { llmLogs } from "@/lib/db/schema";
import { getAgentConfig } from "@/lib/agents/config";
import type { AgentKey } from "@/lib/agents/prompts";
import { AiNotConfiguredError } from "@/lib/ai/errors";
import type { ChatClient } from "@/lib/ai/chat";

export interface RunAgentInput {
  key: AgentKey;
  userPrompt: string;
  schemaName: string;
  schema: Record<string, unknown>;
  ticketId: string;
  graphThreadId: string;
  chat: ChatClient;
  systemPrompt?: string;
  signal?: AbortSignal;
}

export async function runAgent<T>(input: RunAgentInput): Promise<T> {
  input.signal?.throwIfAborted();
  // Throws AgentDisabledError when the agent is off. Failing closed is
  // deliberate: routing around a missing triage step would produce
  // confidently wrong behavior downstream.
  const agent = await getAgentConfig(input.key);
  input.signal?.throwIfAborted();

  if (!agent.deploymentName) {
    throw new AiNotConfiguredError(
      `Agent "${input.key}" has no deployment, and no active chat deployment is configured. Set one in Settings → AI Provider.`
    );
  }

  const systemPrompt = input.systemPrompt ?? agent.prompt;
  const result = await input.chat<T>({
    deploymentName: agent.deploymentName,
    systemPrompt,
    userPrompt: input.userPrompt,
    temperature: agent.temperature,
    schemaName: input.schemaName,
    schema: input.schema,
    ...(input.signal && { signal: input.signal }),
  });
  input.signal?.throwIfAborted();

  // Logged after the call rather than around it: a failed call throws a typed
  // error the handler acts on, and a log row for a request that produced
  // nothing would only pollute the per-agent cost trail.
  await db.insert(llmLogs).values({
    ticketId: input.ticketId,
    agentId: agent.id,
    graphThreadId: input.graphThreadId,
    prompt: `${systemPrompt}\n\n---\n\n${input.userPrompt}`,
    response: result.rawResponse,
    model: result.modelName,
  });

  return result.data;
}
