import { auth } from "@/lib/auth/server";
import { getMailboxConnection, updateMailboxSendMode } from "@/lib/mailbox/connection";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || (session.user as { role: string }).role !== "admin") {
    return Response.json({ error: "Only admins can change mailbox replies." }, { status: 403 });
  }

  const { id } = await params;
  const body = await request.json().catch(() => null) as { sendMode?: unknown } | null;
  if (body?.sendMode !== "send" && body?.sendMode !== "draft") {
    return Response.json({ error: "Choose Send or Save as draft." }, { status: 400 });
  }
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
    return Response.json({ error: "Mailbox not found." }, { status: 404 });
  }
  const mailbox = await getMailboxConnection(id);
  if (!mailbox) return Response.json({ error: "Mailbox not found." }, { status: 404 });
  if (body.sendMode === "draft" && mailbox.provider !== "microsoft") {
    return Response.json({ error: "Saving replies as drafts is available for Microsoft mailboxes." }, { status: 422 });
  }
  if (!await updateMailboxSendMode(id, body.sendMode)) {
    return Response.json({ error: "Mailbox not found." }, { status: 404 });
  }
  return Response.json({ sendMode: body.sendMode });
}
