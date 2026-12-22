import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Sidebar, SidebarProvider } from "@/components/ui/sidebar";
import { AccountDropdown } from "./account-dropdown";

const mobile = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: mobile }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/auth/client", () => ({ signOut: vi.fn() }));

function renderAccount(role: "admin" | "agent", open = true) {
  return render(
    <SidebarProvider defaultOpen={open}>
      <Sidebar collapsible="icon">
        <AccountDropdown name="Taylor Lane" email="taylor@example.test" initials="TL" role={role} />
      </Sidebar>
    </SidebarProvider>
  );
}

it.each([["admin", "Admin"], ["agent", "Agent"]] as const)("shows the %s role in the profile and menu", async (role, label) => {
  mobile.mockReturnValue(false);
  renderAccount(role);
  const button = screen.getByRole("button", { name: "Open account menu" });
  expect(within(button).getByText("Taylor Lane").nextElementSibling).toHaveTextContent(label);
  fireEvent.click(button);
  const accountMenu = await screen.findByRole("menu");
  expect(within(accountMenu).getByText(label)).toBeVisible();
  expect(within(accountMenu).getByText("taylor@example.test")).toBeVisible();
});

it("includes the role in the icon rail's accessible label", () => {
  mobile.mockReturnValue(false);
  renderAccount("agent", false);
  expect(screen.getByRole("button", { name: "Open account menu for Taylor Lane (Agent)" })).toBeInTheDocument();
});

it("includes the role in the phone button's accessible label", () => {
  mobile.mockReturnValue(true);
  render(
    <SidebarProvider>
      <AccountDropdown name="Taylor Lane" email="taylor@example.test" initials="TL" role="admin" />
    </SidebarProvider>
  );
  const button = screen.getByRole("button", { name: "Open account menu for Taylor Lane (Admin)" });
  expect(within(button).getByText("Taylor Lane").nextElementSibling).toBe(within(button).getByText("Admin"));
  expect(within(button).getByText("Admin")).toBeVisible();
  expect(within(button).queryByText("taylor@example.test")).not.toBeInTheDocument();
});
