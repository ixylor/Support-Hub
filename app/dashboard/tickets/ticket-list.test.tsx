import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { countFolders, groupInbox, type InboxRow } from "@/lib/tickets/inbox";
import { TicketList } from "./ticket-list";

const navigation = vi.hoisted(() => ({ query: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/tickets",
  useRouter: () => ({ push: navigation.push, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(navigation.query),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

const mailbox = { id: "support", address: "support@example.test", lastPolledAt: null };
const now = Date.parse("2026-12-22T12:00:00Z");

function row(id: string, status: InboxRow["status"], at: string): InboxRow {
  return {
    id: id.replaceAll(" ", "-"), status, subject: id, lastMessageAt: new Date(at), requesterEmail: "hannah@example.test", senderName: "Hannah",
    preview: null, approvalKind: null, category: "technical", priority: null, assigneeId: status === "new" ? "viewer" : null,
    mailbox, mailboxProvider: "microsoft", source: "email",
  };
}

const rows = [
  row("New email", "new", "2026-12-22T12:00:00Z"),
  row("Waiting email", "waiting_on_customer", "2026-12-21T12:00:00Z"),
  row("Review email", "pending_review", "2026-12-20T10:00:00Z"),
  row("Older email", "approved", "2026-12-19T10:00:00Z"),
  row("Filed email", "triaged_out", "2026-12-18T10:00:00Z"),
  row("Resolved email", "resolved", "2026-12-18T10:00:00Z"),
];

function list(role: "admin" | "agent" = "admin") {
  return render(<TicketList rows={rows} counts={countFolders(rows)} mailboxes={[mailbox]}
    viewer={{ role, id: "viewer" }} now={now} />);
}

beforeEach(() => { navigation.query = ""; });

describe("Inbox folders", () => {
  it("shows pending review before date groups and links to the filed folder", () => {
    list();
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings.map((heading) => heading.textContent)).toEqual(["Needs you", "Today", "Yesterday", "Earlier"]);
    expect(within(screen.getByRole("region", { name: "Needs you" })).getByRole("link", { name: "Review email" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Resolved email" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Filed email" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "1 email needs no reply" })).toHaveAttribute("href", "/dashboard/tickets?queue=triaged_out");
  });

  it("honors folder and mailbox filters in links and searches the category", () => {
    navigation.query = "queue=open&mailbox=support";
    list();
    expect(screen.getAllByTestId("ticket-row")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "New email" })).toHaveAttribute("href", "/dashboard/tickets/New-email?queue=open&mailbox=support");
    const search = screen.getByRole("searchbox", { name: "Search email" });
    fireEvent.change(search, { target: { value: "Technical" } });
    expect(screen.getAllByTestId("ticket-row")).toHaveLength(2);
    fireEvent.change(search, { target: { value: "older" } });
    expect(screen.getAllByTestId("ticket-row")).toHaveLength(1);
  });

  it("handles legacy assignment filters and restricts the filed folder to admins", () => {
    navigation.query = "filter=mine";
    const inbox = list();
    expect(screen.getAllByTestId("ticket-row")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "New email" })).toBeVisible();
    inbox.unmount();
    navigation.query = "queue=triaged_out";
    list("agent");
    expect(screen.queryByRole("link", { name: "Filed email" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /No reply needed/ })).not.toBeInTheDocument();
  });

  it("groups by the viewer's calendar date across daylight-saving time", () => {
    const received = row("Late email", "new", "2026-11-02T04:45:00Z");
    const instant = new Date("2026-11-02T05:30:00Z");
    expect(groupInbox([received], instant, "America/New_York")[0].label).toBe("Yesterday");
    expect(groupInbox([received], instant, "UTC")[0].label).toBe("Today");
  });
});
