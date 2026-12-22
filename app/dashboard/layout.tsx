import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { ImeldLogo } from "@/components/brand/imeld-logo";
import { Badge } from "@/components/ui/badge";
import { DashboardContent, Nav } from "@/components/dashboard/nav";
import { AccountDropdown } from "@/components/dashboard/account-dropdown";
import { Toaster } from "@/components/ui/toast";
import { ThemeToggle } from "@/components/dashboard/theme-toggle";
import { isThemeValue, THEME_COOKIE_NAME } from "@/lib/theme";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { loadFolderCounts } from "./tickets/inbox-data";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");

  const role = (session.user as { role: "agent" | "admin" }).role;
  const userName = session.user.name?.trim() || "User";
  const initials = userName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  const [preferences, counts] = await Promise.all([cookies(), loadFolderCounts({ id: session.user.id, role })]);
  const defaultOpen = preferences.get("sidebar_state")?.value !== "false";
  const themeCookie = preferences.get(THEME_COOKIE_NAME)?.value;
  const defaultTheme = isThemeValue(themeCookie) ? themeCookie : "system";

  return (
    <SidebarProvider defaultOpen={defaultOpen} className="dashboard h-dvh min-h-0 overflow-hidden" style={{ "--sidebar-width": "15rem", "--sidebar-width-icon": "3.25rem" } as React.CSSProperties}>
      <Sidebar collapsible="icon">
        <SidebarHeader className="flex-row items-center justify-between gap-1 px-4 pt-4 pb-4 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:px-1">
          <div className="flex min-w-0 items-center gap-2">
            <ImeldLogo className="h-[30px] w-auto group-data-[collapsible=icon]:hidden" />
            <Badge variant="outline" className="evergreen-beta group-data-[collapsible=icon]:hidden">Beta</Badge>
            <ImeldLogo mark className="hidden size-[30px] group-data-[collapsible=icon]:block" />
          </div>
          <SidebarTrigger className="hidden md:inline-flex" />
          <SidebarTrigger className="md:hidden" size="icon-lg" aria-label="Close menu" />
        </SidebarHeader>
        <SidebarContent className="pt-1">
          <Nav role={role} counts={counts} />
        </SidebarContent>
        <SidebarFooter className="evergreen-account gap-1 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:px-0">
          <ThemeToggle defaultTheme={defaultTheme} />
          <AccountDropdown name={userName} email={session.user.email} initials={initials} role={role} />
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset className="h-dvh min-h-0 min-w-0 overflow-hidden">
        <DashboardContent role={role}>{children}</DashboardContent>
      </SidebarInset>
      <Toaster />
    </SidebarProvider>
  );
}
