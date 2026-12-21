import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { listAgentConfigs } from "@/lib/agents/config";
import { listAgentPromptVersions } from "@/lib/agents/prompts";
import { listDeployments } from "@/lib/ai/config";
import { PageHeader } from "@/components/dashboard/page-header";
import { AgentCard } from "../agent-card";

export default async function AgentPage({ params }: { params: Promise<{ agentKey: string }> }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session || (session.user as { role: string }).role !== "admin") redirect("/dashboard");

  const { agentKey } = await params;
  const agent = (await listAgentConfigs()).find(({ key }) => key === agentKey);
  if (!agent) notFound();
  const [deployments, history] = await Promise.all([listDeployments(), listAgentPromptVersions(agent.key)]);

  return (
    <div className="w-full min-w-0 max-w-3xl">
      <Link href="/dashboard/settings/agents" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:underline">&larr; Agents</Link>
      <PageHeader title={agent.name} description={agent.description} />
      <AgentCard key={agent.key} agent={agent} history={history} deployments={deployments.filter(({ role }) => role === "chat")
        .map(({ id, deploymentName }) => ({ id, deploymentName }))} />
    </div>
  );
}
