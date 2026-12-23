import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { findVisibleTicketNumber, type TicketViewer } from "@/lib/tickets/queries";
import { parseTicketNumber } from "@/lib/tickets/reference";

export default async function TicketNumberPage({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params;
  if (!/^(?:IMD-)?[1-9][0-9]{3,9}$/.test(reference)) notFound();
  const number = parseTicketNumber(reference);
  if (!number) notFound();
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login?ticket=" + number);
  const ticket = await findVisibleTicketNumber(number, {
    id: session.user.id, role: (session.user as { role: TicketViewer["role"] }).role,
  });
  if (!ticket) notFound();
  redirect("/dashboard/tickets/" + ticket.id);
}
