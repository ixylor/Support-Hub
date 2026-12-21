import { auth } from "@/lib/auth/server";
import { addApplicationMailbox, addSharedMicrosoftMailbox, MailboxAlreadyConnectedError } from "@/lib/mailbox/connection";
import { MailboxAccessError, MailboxRequestError } from "@/lib/mailbox/errors";

export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || (session.user as { role: string }).role !== "admin") {
    return Response.json({ error: "Only admins can add a mailbox." }, { status: 403 });
  }

  const body = await request.json().catch(() => null) as { provider?: unknown; mailboxAddress?: unknown; authMode?: unknown } | null;
  const mailboxAddress = typeof body?.mailboxAddress === "string" ? body.mailboxAddress.trim() : "";
  if (body?.provider !== "microsoft" || mailboxAddress.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mailboxAddress)) {
    return Response.json({ error: "Enter a valid Microsoft 365 mailbox address." }, { status: 400 });
  }
  if (body.authMode !== undefined && body.authMode !== "application" && body.authMode !== "delegated") {
    return Response.json({ error: "Choose a Microsoft mailbox access mode." }, { status: 400 });
  }

  try {
    const input = { mailboxAddress, connectedByUserId: session.user.id };
    const { id } = body.authMode === "delegated"
      ? await addSharedMicrosoftMailbox(input)
      : await addApplicationMailbox({ ...input, provider: "microsoft" });
    return Response.json({ id }, { status: 201 });
  } catch (error) {
    if (error instanceof MailboxAlreadyConnectedError) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof MailboxAccessError || error instanceof MailboxRequestError) {
      return Response.json({ error: error.message }, { status: 422 });
    }
    console.error("Unable to add Microsoft 365 mailbox:", error instanceof Error ? error.name : typeof error);
    return Response.json({ error: "Unable to add the Microsoft 365 mailbox." }, { status: 502 });
  }
}
