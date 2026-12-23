"use client";

import { usePathname } from "next/navigation";
import { TICKETS_PATH } from "@/lib/tickets/inbox";
import { cn } from "@/lib/utils";

export function InboxPanes({ list, children }: { list: React.ReactNode; children: React.ReactNode }) {
  const open = usePathname().startsWith(TICKETS_PATH + "/");
  return (
    <div data-ticket-panes="" className="flex h-full min-h-0 min-w-0">
      <section aria-label="Email list" className={cn("min-h-0 min-w-0 flex-1 flex-col bg-inbox-list min-[1080px]:w-[400px] min-[1080px]:flex-none min-[1080px]:border-r", open ? "hidden min-[1080px]:flex" : "flex")}>
        {list}
      </section>
      <section aria-label="Email" className={cn("min-h-0 min-w-0 flex-1 flex-col bg-background", open ? "flex" : "hidden min-[1080px]:flex")}>
        {children}
      </section>
    </div>
  );
}
