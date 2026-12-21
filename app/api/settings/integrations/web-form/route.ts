import { auth } from "@/lib/auth/server";
import { setWebFormMailbox } from "@/lib/public-requests/mailbox";

export async function PATCH(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || session.user.role !== "admin") {
    return Response.json({ error: "Admin access is required." }, { status: 403 });
  }
  const input = await request.json().catch(() => null);
  const mailboxId: unknown = input?.mailboxId;
  if (mailboxId !== null && (typeof mailboxId !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(mailboxId))) {
    return Response.json({ error: "Choose a valid mailbox." }, { status: 400 });
  }
  if (!await setWebFormMailbox(mailboxId)) {
    return Response.json({ error: "Choose an active mailbox." }, { status: 409 });
  }
  return Response.json({ ok: true });
}
