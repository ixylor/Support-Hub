import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import type { TicketViewer } from "@/lib/tickets/queries";
import { getRenderedTicketActivity } from "@/lib/tickets/activity-query";
import { loadInbox } from "./inbox-data";
import { TicketList } from "./ticket-list";
import { InboxPanes } from "./inbox-panes";
import { TicketActivityProvider } from "./live-ticket-refresh";

export default async function TicketsLayout({ children }: { children: React.ReactNode }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");
  const viewer: TicketViewer = { id: session.user.id, role: (session.user as TicketViewer).role };
  const initial = await getRenderedTicketActivity(viewer.id, viewer.role);
  const { rows, counts, mailboxes, now } = await loadInbox(viewer);

  return (
    <TicketActivityProvider initial={initial}>
      <InboxPanes list={<TicketList rows={rows} counts={counts} mailboxes={mailboxes} viewer={viewer} now={now} />}>
        {children}
      </InboxPanes>
    </TicketActivityProvider>
  );
}
