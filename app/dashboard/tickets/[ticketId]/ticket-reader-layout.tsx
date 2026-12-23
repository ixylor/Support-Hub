"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button, buttonVariants } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ticketHref } from "@/lib/tickets/inbox";
import { NewTicketActivity } from "../live-ticket-refresh";

export function TicketRouteLink({ ticketId, ...props }: Omit<React.ComponentProps<typeof Link>, "href"> & { ticketId?: string }) {
  const query = new URLSearchParams(useSearchParams());
  return <Link href={ticketHref(query, ticketId)} scroll={false} {...props} />;
}

export function TicketReaderLayout({ subject, reference, toolbar, properties, details, dock, children }: {
  subject: string;
  reference?: React.ReactNode;
  toolbar: ReactNode;
  properties: ReactNode;
  details: ReactNode;
  dock: ReactNode;
  children: ReactNode;
}) {
  const mobile = useIsMobile();
  const [showDetails, setShowDetails] = useState(false);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <header className="shrink-0 border-b">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-4 pt-2 pb-2 max-md:border-b md:gap-2 md:px-8 md:pt-4 md:pb-0">
          <TicketRouteLink aria-label="Back to inbox" className={`${buttonVariants({ variant: "ghost", size: "icon-lg" })} mr-auto min-[1080px]:hidden`}><ChevronLeft /></TicketRouteLink>
          {toolbar}
          <NewTicketActivity />
          <Button size="sm" variant="ghost" className="ml-auto hidden md:inline-flex" aria-expanded={showDetails} aria-controls={showDetails ? "reader-details" : undefined}
            onClick={() => setShowDetails(!showDetails)}>{showDetails ? "Hide details" : "Details"}</Button>
        </div>
        <div className="flex min-w-0 flex-col gap-3 px-4 py-4 md:px-8">
          <div className="flex min-w-0 flex-col items-start gap-x-2 gap-y-1.5 md:flex-row md:flex-wrap md:items-baseline">
            <h1 className="max-h-[16dvh] overflow-y-auto text-[28px] leading-[1.12] font-extrabold tracking-tight wrap-anywhere md:text-[30px]">{subject}</h1>
            {reference}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {properties}
            <div className="ml-auto md:hidden">
              {mobile && <Sheet>
                <SheetTrigger render={<Button variant="ghost" size="sm">Details</Button>} />
                <SheetContent side="bottom" className="dashboard-form max-h-[90dvh] gap-4 overflow-y-auto overscroll-contain rounded-t-2xl px-4 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
                  <SheetTitle className="pr-12 font-heading text-xl">Ticket details</SheetTitle>
                  {details}
                </SheetContent>
              </Sheet>}
            </div>
          </div>
        </div>
      </header>
      <div className="min-h-16 flex-1 overflow-y-auto overscroll-contain px-4 py-3 md:px-8 md:py-6">
        {showDetails && <aside id="reader-details" aria-label="Ticket details" className="mb-5 hidden md:block">{details}</aside>}
        {children}
      </div>
      <div className="flex max-h-[60dvh] min-h-0 flex-col md:max-h-[50dvh]">{dock}</div>
    </div>
  );
}

export function TicketDetailsSection({ title, children }: { title: string; children: ReactNode }) {
  const storageKey = "ticket-details-" + title.toLowerCase().replaceAll(" ", "-");
  const restore = useCallback((element: HTMLDetailsElement | null) => {
    if (element) element.open = localStorage.getItem(storageKey) === "true";
  }, [storageKey]);

  return (
    <details ref={restore} onToggle={(event) => localStorage.setItem(storageKey, String(event.currentTarget.open))} className="group border-t">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md py-2 text-sm font-medium">
        {title}<ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" />
      </summary>
      <div className="pb-3">{children}</div>
    </details>
  );
}
