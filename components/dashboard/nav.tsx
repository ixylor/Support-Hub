"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Archive, BarChart3, BookOpen, Bot, Cable, Check, Clock, Inbox, Mail, Menu, Reply, SlidersHorizontal, UsersRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ImeldLogo } from "@/components/brand/imeld-logo";
import { Separator } from "@/components/ui/separator";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { folderHref, FOLDERS, selectedFolder, TICKETS_PATH, type Folder } from "@/lib/tickets/inbox";
import { cn } from "@/lib/utils";
import { useProcessingCount } from "@/app/dashboard/tickets/live-ticket-refresh";

const adminLinks = [
  { href: "/dashboard/knowledge-base", label: "Knowledge base", short: "Knowledge", icon: BookOpen },
  { href: "/dashboard/analytics", label: "Analytics", short: "Analytics", icon: BarChart3 },
  { href: "/dashboard/settings/agents", label: "Agents", icon: SlidersHorizontal },
  { href: "/dashboard/settings/integrations", label: "Integrations", icon: Cable },
  { href: "/dashboard/settings/ai-provider", label: "Model provider", icon: Bot },
  { href: "/dashboard/settings/users", label: "Users", icon: UsersRound },
];
const folderIcons = {
  inbox: Inbox, needs_review: Clock, open: Mail, waiting_on_customer: Reply, triaged_out: Archive, resolved: Check, all: Inbox,
};

type NavProps = { role: "agent" | "admin"; counts: Record<Folder, number> };

function visibleFolders(role: NavProps["role"]) {
  return FOLDERS.filter(({ value }) => value !== "all" && (role === "admin" || value !== "triaged_out"));
}

export function Nav({ role, counts }: NavProps) {
  const pathname = usePathname();
  const params = useSearchParams();
  const { setOpenMobile } = useSidebar();
  const inTickets = pathname === TICKETS_PATH || pathname.startsWith(TICKETS_PATH + "/");
  const query = new URLSearchParams(inTickets ? params : undefined);
  const current = selectedFolder(query, role === "admin");
  const processing = useProcessingCount();

  return (
    <nav aria-label="Main" className="flex flex-col gap-4 px-3 group-data-[collapsible=icon]:px-1">
      <SidebarMenu>
        {visibleFolders(role).map(({ value, label }) => {
          const Icon = folderIcons[value];
          const active = inTickets && current === value;
          return (
            <SidebarMenuItem key={value}>
              <SidebarMenuButton isActive={active} tooltip={label} aria-label={label + ", " + counts[value] + (value === "inbox" && processing ? `, ${processing} processing` : "")} aria-current={active ? "page" : undefined}
                className="evergreen-menu-item h-[38px]" render={<Link href={folderHref(query, value, role === "admin")} onClick={() => setOpenMobile(false)} scroll={false} />}>
                <Icon />
                <span className="group-data-[collapsible=icon]:hidden">{label}</span>
                {value === "inbox" && processing > 0 && <span className="whitespace-nowrap text-xs text-sidebar-muted group-data-[collapsible=icon]:hidden">{processing} processing</span>}
                {value === "needs_review" && counts[value] > 0
                  ? <Badge variant="secondary" className="evergreen-count ml-auto group-data-[collapsible=icon]:hidden">{counts[value]}</Badge>
                  : <span className="ml-auto text-xs tabular-nums group-data-[collapsible=icon]:hidden">{counts[value]}</span>}
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
      {role === "admin" && <>
        <Separator className="bg-sidebar-border" />
        <SidebarMenu>
          {adminLinks.map(({ href, label, icon: Icon }) => {
            const active = pathname === href || pathname.startsWith(href + "/");
            return (
              <SidebarMenuItem key={href}>
                <SidebarMenuButton isActive={active} aria-current={active ? "page" : undefined} tooltip={label} aria-label={label} className="evergreen-menu-item h-[38px]"
                  render={<Link href={href} onClick={() => setOpenMobile(false)} />}>
                  <Icon />
                  <span className="group-data-[collapsible=icon]:hidden">{label}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </>}
    </nav>
  );
}

export function MobileFolders({ role, counts }: NavProps) {
  const query = new URLSearchParams(useSearchParams());
  const admin = role === "admin";
  const current = selectedFolder(query, admin);
  const processing = useProcessingCount();
  return (
    <nav aria-label="Ticket folders" className="flex gap-2 overflow-x-auto p-0.5 [scrollbar-width:none] md:hidden">
      {visibleFolders(role).map(({ value, label }) => (
        <Link key={value} href={folderHref(query, value, admin)} aria-current={current === value ? "page" : undefined} scroll={false}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-sidebar-accent px-3.5 text-sm font-bold aria-[current=page]:bg-background aria-[current=page]:text-foreground">
          {label} <span className="tabular-nums">{counts[value]}</span>
          {value === "inbox" && processing > 0 && <span className="ml-1 text-xs font-medium">{processing} processing</span>}
        </Link>
      ))}
    </nav>
  );
}

const pageTitles: Record<string, string> = {
  "/dashboard/setup": "Setup",
  "/dashboard/settings/account": "My account",
  "/dashboard": "Support workspace",
};

export function DashboardContent({ role, children }: { role: NavProps["role"]; children: React.ReactNode }) {
  const pathname = usePathname();
  const isReader = pathname.startsWith(TICKETS_PATH + "/");
  const isInbox = isReader || pathname === TICKETS_PATH;
  const { setOpenMobile, openMobile } = useSidebar();
  const destinations = [
    { href: TICKETS_PATH, label: "Inbox", icon: Inbox },
    ...(role === "admin" ? adminLinks.slice(0, 2).map(({ href, short, icon }) => ({ href, label: short, icon })) : []),
  ];
  const pageTitle = pageTitles[pathname] ?? adminLinks.find(({ href }) => pathname === href || pathname.startsWith(href + "/"))?.label ?? "Support";

  return (
    <div className={cn("flex h-full min-h-0 min-w-0 flex-col", !isReader && "max-md:pb-[calc(4.25rem+env(safe-area-inset-bottom))]")}>
      {!isInbox && (
        <header className="flex min-h-16 shrink-0 items-center gap-4 bg-sidebar px-4 text-sidebar-foreground md:hidden">
          <ImeldLogo mark className="size-8" />
          <span className="truncate font-heading text-lg font-extrabold">{pageTitle}</span>
        </header>
      )}
      <div className={cn("min-h-0 min-w-0 flex-1", !isInbox && "overflow-y-auto bg-background px-4 py-5 sm:px-6 lg:px-8 lg:py-7")}>{children}</div>
      {!isReader && (
        <nav aria-label="Dashboard tabs" className="fixed inset-x-0 bottom-0 z-20 flex border-t bg-background pb-[env(safe-area-inset-bottom)] text-muted-foreground md:hidden">
          {destinations.map(({ href, label, icon: Icon }) => {
            const active = pathname === href || pathname.startsWith(href + "/");
            return (
              <Link key={href} href={href} aria-current={active ? "page" : undefined}
                className="flex h-[calc(4.25rem-1px)] min-w-0 flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold aria-[current=page]:text-primary">
                <Icon className="size-5" />{label}
              </Link>
            );
          })}
          <button type="button" aria-expanded={openMobile} onClick={() => setOpenMobile(!openMobile)}
            className="flex h-[calc(4.25rem-1px)] min-w-0 flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold">
            <Menu className="size-5" />More
          </button>
        </nav>
      )}
    </div>
  );
}
