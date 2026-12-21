import Link from "next/link";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { ArrowRight, BookOpen, Inbox, Settings2 } from "lucide-react";
import { PageHeader } from "@/components/dashboard/page-header";
import { auth } from "@/lib/auth/server";
import { getAzureCredentials, getActiveDeployment } from "@/lib/ai/config";
import { getMailboxReadiness, listMailboxConnections } from "@/lib/mailbox/connection";
import { getWorkflowSettings } from "@/lib/workflow/settings";

const destinations = [
  { href: "/dashboard/tickets", label: "Open tickets", description: "Review conversations and follow up with customers.", icon: Inbox },
  { href: "/dashboard/knowledge-base", label: "Knowledge base", description: "Keep answers and internal guidance easy to find.", icon: BookOpen },
  { href: "/dashboard/settings/agents", label: "Configure agents", description: "Tune workflows, models, and support automation.", icon: Settings2 },
];

export default async function DashboardPage() {
  const session = await auth.api.getSession({ headers: await headers() });
  const isAdmin = (session?.user as { role?: string } | undefined)?.role === "admin";
  const visibleDestinations = isAdmin ? destinations : destinations.slice(0, 1);
  const setupState = isAdmin
    ? await Promise.all([
        getAzureCredentials(),
        getActiveDeployment("chat"),
        listMailboxConnections(),
        getWorkflowSettings(),
      ])
    : null;
  const setupIncomplete =
    isAdmin &&
    setupState !== null &&
    !(setupState[0] && setupState[1] && getMailboxReadiness(setupState[2]).ready && setupState[3].isEnabled);

  // Keep the first admin visit focused: the setup checklist is the only
  // useful destination until the required connections exist.
  if (setupIncomplete) {
    redirect("/dashboard/setup");
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8">
      <PageHeader title="Support workspace" description="Review tickets and manage your support tools." />

      <section>
        <div className="grid gap-3 md:grid-cols-3">
          {visibleDestinations.map(({ href, label, description, icon: Icon }) => (
            <Link key={href} href={href} className="group rounded-md border bg-card p-5 hover:border-primary/50 hover:bg-primary/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <div className="mb-8 flex items-center justify-between">
                <span className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary"><Icon className="size-5" /></span>
                <ArrowRight className="size-4 text-muted-foreground " />
              </div>
              <h3 className="text-sm font-semibold">{label}</h3>
              <p className="mt-1 text-sm leading-5 text-muted-foreground">{description}</p>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
