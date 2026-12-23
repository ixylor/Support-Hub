import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { countFolders, groupInbox, type InboxRow } from "@/lib/tickets/inbox";
import { TicketList } from "./ticket-list";
import { TicketActivityProvider } from "./live-ticket-refresh";

const navigation = vi.hoisted(() => ({ query: "", push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/tickets",
  useRouter: () => ({ push: navigation.push, refresh: navigation.refresh }),
  useSearchParams: () => new URLSearchParams(navigation.query),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

const mailbox = { id: "support", address: "support@example.test", lastPolledAt: null };
const now = Date.parse("2026-12-22T12:00:00Z");

function row(id: string, status: InboxRow["status"], at: string): InboxRow {
  return {
    number: 1042,
    id: id.replaceAll(" ", "-"), status, subject: id, lastMessageAt: new Date(at), requesterEmail: "hannah@example.test", senderName: "Hannah",
    preview: null, customerNotIncluded: false, approvalKind: null, category: "technical", priority: null, assigneeId: status === "new" ? "viewer" : null,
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
  it("replaces the status chip and preview while a ticket is processing", () => {
    const fetchActivity = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchActivity);
    const view = render(
      <TicketActivityProvider initial={{ version: "a", mailboxChecks: {}, processing: [{
        id: rows[0].id, workId: "run", status: "running", startedAt: now, step: "choosing",
      }] }}>
        <TicketList rows={rows} counts={countFolders(rows)} mailboxes={[mailbox]} viewer={{ role: "admin", id: "viewer" }} now={now} />
      </TicketActivityProvider>,
    );
    try {
      const active = screen.getByRole("link", { name: "New email" });
      expect(within(active).getByTestId("ticket-status")).toHaveTextContent("Processing");
      expect(within(active).getByText("Choosing how to handle it")).toBeVisible();
      expect(within(active).queryByText("New", { exact: true })).not.toBeInTheDocument();
      expect(within(screen.getByRole("link", { name: "Waiting email" })).getByTestId("ticket-status")).not.toHaveTextContent("Processing");
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("updates the check time from polling without refreshing the list", async () => {
    const personal = { id: "personal", address: "personal@example.test", lastPolledAt: null };
    const initial = { version: "a", processing: [], mailboxChecks: {} };
    const supportCheck = "2026-12-22T11:59:00.000Z";
    const personalCheck = "2026-12-22T12:00:00.000Z";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      ...initial, mailboxChecks: { support: supportCheck, personal: personalCheck },
    })));
    const inbox = () => (
      <TicketActivityProvider initial={initial}>
        <TicketList rows={rows} counts={countFolders(rows)} mailboxes={[mailbox, personal]}
          viewer={{ role: "admin", id: "viewer" }} now={now} />
      </TicketActivityProvider>
    );
    const view = render(inbox());
    try {
      const checkedTime = () => screen.getByText("Checked").querySelector("time");
      await waitFor(() => expect(checkedTime()).toHaveAttribute("datetime", personalCheck));
      navigation.query = "mailbox=support";
      view.rerender(inbox());
      expect(checkedTime()).toHaveAttribute("datetime", supportCheck);
      expect(navigation.refresh).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "New activity" })).not.toBeInTheDocument();
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
    }
  });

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
