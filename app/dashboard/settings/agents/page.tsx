import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { listAgentConfigs } from "@/lib/agents/config";
import { getWorkflowSettings } from "@/lib/workflow/settings";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/dashboard/page-header";
import { ResponsiveDialog } from "@/components/dashboard/responsive-dialog";
import { ResponsiveList } from "@/components/dashboard/responsive-list";
import { WorkflowPanel } from "./workflow-panel";

export default async function AgentSettingsPage() {
  // The nav hides this link from non-admins, but that alone doesn't stop
  // direct navigation — the layout only checks for a session, not a role.
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session || (session.user as { role: string }).role !== "admin") {
    redirect("/dashboard");
  }

  const [agents, settings] = await Promise.all([listAgentConfigs(), getWorkflowSettings()]);
  return (
    <div className="min-w-0">
      <PageHeader title="Agents" description="Manage the prompts and settings for each workflow step." action={
        <ResponsiveDialog title="Workflow settings" trigger={<Button variant="outline">Workflow settings</Button>}>
          <WorkflowPanel initial={settings} />
        </ResponsiveDialog>
      } />
      <ResponsiveList columns={[{ name: "Agent", width: "25%" }, { name: "Description" }, { name: "Deployment", width: "22%" },
        { name: "Prompt", width: "11%" }, { name: "State", width: "12%" }]}
        rows={agents.map((agent) => {
          const title = <Link className="block truncate font-medium hover:underline after:absolute after:inset-0" title={agent.name} href={"/dashboard/settings/agents/" + agent.key}>{agent.name}</Link>;
          const deployment = agent.deploymentName ?? "Not configured";
          const state = agent.isEnabled ? "Enabled" : "Disabled";
          return {
            id: agent.id, title, meta: <span title={agent.description}>{deployment} · v{agent.promptVersion} · {state}</span>,
            cells: [title, <span key="description" title={agent.description}>{agent.description}</span>,
              <span key="model" title={deployment}>{deployment}</span>, "v" + agent.promptVersion, state],
          };
        })}
      />
    </div>
  );
}
