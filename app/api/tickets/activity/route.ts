import { auth } from "@/lib/auth/server";
import { getTicketActivity } from "@/lib/tickets/activity-query";
import type { TicketViewer } from "@/lib/tickets/queries";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return Response.json({ error: "Sign in to view ticket activity." }, { status: 401, headers });

  const { id, role } = session.user as TicketViewer;
  return Response.json(await getTicketActivity({ id, role }), { headers });
}
