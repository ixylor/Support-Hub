import { auth } from "@/lib/auth/server";
import { disconnectMailbox } from "@/lib/mailbox/connection";

export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || (session.user as { role: string }).role !== "admin") {
    return Response.json({ error: "Only admins can disconnect a mailbox." }, { status: 403 });
  }

  const body = await request.json().catch(() => null) as { connectionId?: unknown } | null;
  if (typeof body?.connectionId !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(body.connectionId)) {
    return Response.json({ error: "A valid connection ID is required." }, { status: 400 });
  }
  if (!(await disconnectMailbox(body.connectionId))) {
    return Response.json({ error: "Mailbox connection not found." }, { status: 404 });
  }
  return Response.json({ ok: true });
}
