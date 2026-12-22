import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import type { TicketViewer } from "@/lib/tickets/queries";
import { loadInbox } from "./inbox-data";
import { TicketList } from "./ticket-list";
import { InboxPanes } from "./inbox-panes";
import { LiveTicketRefresh } from "./live-ticket-refresh";

export default async function TicketsLayout({ children }: { children: React.ReactNode }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");
  const viewer: TicketViewer = { id: session.user.id, role: (session.user as TicketViewer).role };
  const { rows, counts, mailboxes, now } = await loadInbox(viewer);

  return (
    <InboxPanes list={<TicketList rows={rows} counts={counts} mailboxes={mailboxes} viewer={viewer} now={now} />}>
      <LiveTicketRefresh />
      {children}
    </InboxPanes>
  );
}
