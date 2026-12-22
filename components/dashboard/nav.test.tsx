import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { SidebarProvider } from "@/components/ui/sidebar";
import { countFolders } from "@/lib/tickets/inbox";
import { Nav } from "./nav";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/tickets",
  useSearchParams: () => new URLSearchParams(),
}));

window.matchMedia ??= vi.fn().mockImplementation((query: string) => ({
  matches: false,
  media: query,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
}));

function renderNav(role: "agent" | "admin") {
  return render(
    <SidebarProvider>
      <Nav role={role} counts={countFolders([{ status: "pending_review" }])} />
    </SidebarProvider>
  );
}

describe("Nav", () => {
  it("shows Inbox and the permitted folders for an agent", () => {
    renderNav("agent");
    expect(screen.getByRole("link", { name: "Inbox, 1" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Needs review, 1" })).toHaveAttribute("href", "/dashboard/tickets?queue=needs_review");
    for (const name of [/No reply needed/, "Knowledge base", "Analytics"]) {
      expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
    }
  });

  it("shows the filed folder and all six admin destinations to an admin", () => {
    renderNav("admin");
    for (const name of ["Inbox, 1", "No reply needed, 0", "Knowledge base", "Analytics", "Agents", "Integrations", "Model provider", "Users"]) {
      expect(screen.getByRole("link", { name })).toBeInTheDocument();
    }
  });
});
