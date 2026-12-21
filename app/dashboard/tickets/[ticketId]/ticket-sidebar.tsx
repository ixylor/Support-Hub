"use client";

import { useCallback, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

export function TicketDetailsTrigger({ children }: { children: ReactNode }) {
  const mobile = useIsMobile();
  return (
    <div className="lg:hidden">
      <Sheet>
        <SheetTrigger render={<Button variant="outline" className="min-h-11">Details</Button>} />
        <SheetContent side={mobile ? "bottom" : "right"} className="dashboard-form max-md:max-h-[90dvh] overflow-y-auto px-4 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <SheetTitle className="pr-12 text-xl">Ticket details</SheetTitle>
          {children}
        </SheetContent>
      </Sheet>
    </div>
  );
}

export function TicketSidebar({ nextStep, children }: { nextStep: ReactNode; children: ReactNode }) {
  return (
    <aside aria-label="Next step and ticket details"
      className="min-w-0 lg:sticky lg:top-0 lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:max-h-[calc(100dvh-5rem)] lg:overflow-y-auto lg:overscroll-contain lg:pl-1">
      {nextStep}
      <div className="mt-4 hidden lg:block">{children}</div>
    </aside>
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

export function ReplyShortcut() {
  return <Button className="max-md:hidden" onClick={() => document.getElementById("write-reply")?.click()}>Reply</Button>;
}
