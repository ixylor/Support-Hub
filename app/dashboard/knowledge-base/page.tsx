import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { knowledgeBaseReadiness, listEntries, listTags } from "@/lib/kb/entries";
import { DocumentList } from "./document-list";

export default async function KnowledgeBasePage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session || (session.user as { role: string }).role !== "admin") {
    redirect("/dashboard");
  }

  const [entries, tags, readiness] = await Promise.all([
    listEntries(),
    listTags(),
    knowledgeBaseReadiness(),
  ]);

  return (
    <DocumentList
      entries={entries.map((entry) => ({ ...entry, updatedAt: entry.updatedAt.toISOString() }))}
      knownTags={tags}
      canCreate={readiness.ready}
    />
  );
}
