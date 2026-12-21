"use client";

import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export function TicketTabs({ conversation, activity, details, messageCount, activityCount }: {
  conversation: ReactNode;
  activity: ReactNode;
  details: ReactNode;
  messageCount: number;
  activityCount: number;
}) {
  const search = useSearchParams();
  const value = search.get("tab");
  const tab = value === "activity" || value === "details" ? value : "conversation";

  function select(next: string) {
    const url = new URL(window.location.href);
    if (next === "conversation") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.pushState(null, "", url);
  }

  return (
    <Tabs value={tab} onValueChange={select}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b">
        <TabsList variant="line" aria-label="Ticket sections">
          <TabsTrigger className="normal-case tracking-normal" value="conversation">Conversation {messageCount}</TabsTrigger>
          <TabsTrigger className="normal-case tracking-normal" value="activity">Activity {activityCount}</TabsTrigger>
          <TabsTrigger className="normal-case tracking-normal" value="details">Details</TabsTrigger>
        </TabsList>
        <span className="pr-2 text-xs text-muted-foreground">Auto-updates every 15 seconds</span>
      </div>
      <TabsContent keepMounted value="conversation" className="pt-3">{conversation}</TabsContent>
      <TabsContent keepMounted value="activity" className="pt-3">{activity}</TabsContent>
      <TabsContent keepMounted value="details" className="pt-3">{details}</TabsContent>
    </Tabs>
  );
}
