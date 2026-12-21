"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { useIsMobile } from "@/hooks/use-mobile";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SlidersHorizontal, X } from "lucide-react";
import { ResponsiveDialog } from "@/components/dashboard/responsive-dialog";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type Queue = { value: string; label: string; count: number };
export type FilterField = { key: string; label: string; options: [string, string][] };
const selectClass = "min-h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm text-foreground";

function ticketUrl(params: URLSearchParams) {
  return "/dashboard/tickets?" + params.toString();
}

export function QueueControls({ queues, queue, fields, filters }: {
  queues: Queue[];
  queue: string;
  fields: FilterField[];
  filters: Record<string, string>;
}) {
  const router = useRouter();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const params = new URLSearchParams(filters);
  params.set("queue", queue);
  const chips = fields.flatMap((field) => {
    const option = field.options.find(([value]) => value === filters[field.key]);
    if (!option) return [];
    const next = new URLSearchParams(params);
    next.delete(field.key);
    return [{ key: field.key, text: option[1], href: ticketUrl(next) }];
  });

  function queueHref(value: string) {
    const next = new URLSearchParams(params);
    next.set("queue", value);
    return ticketUrl(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = new URLSearchParams({ queue });
    for (const [key, value] of new FormData(event.currentTarget)) {
      if (typeof value === "string" && value) next.set(key, value);
    }
    if (next.get("status") !== (filters.status ?? null) && next.has("status")) next.set("queue", "all");
    setOpen(false);
    router.push(ticketUrl(next), { scroll: false });
  }

  const form = (
    <form key={params.toString()} onSubmit={submit} className="grid min-w-0 grid-cols-2 gap-3">
      {fields.map(({ key, label, options }) => (
        <label key={key} className="min-w-0 space-y-1 text-sm">
          <span>{label}</span>
          <select name={key} aria-label={label} defaultValue={filters[key] || ""} className={selectClass}>
            <option value="">Any</option>
            {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </label>
      ))}
      <Button className="col-span-2 min-h-11" type="submit">Apply filters</Button>
    </form>
  );
  const trigger = <Button className="min-h-11" variant="outline"><SlidersHorizontal /> Filters</Button>;

  return (
    <div className="mb-4 space-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2 max-lg:flex-nowrap">
        <select className={selectClass + " flex-1 lg:hidden"} value={queue} aria-label="Ticket queue"
          onChange={(event) => router.push(queueHref(event.target.value), { scroll: false })}>
          {queues.map(({ value, label, count }) => <option key={value} value={value}>{label} ({count})</option>)}
        </select>
        <nav aria-label="Ticket queues" className="hidden max-w-full rounded-md border bg-muted/40 p-0.5 lg:flex">
          {queues.map(({ value, label, count }) => (
            <Link key={value} href={queueHref(value)} scroll={false} aria-current={queue === value ? "page" : undefined}
              className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-sm px-2 text-[13px] hover:bg-muted aria-[current=page]:bg-background aria-[current=page]:font-semibold xl:px-3">
              {label}
              <span className={value === "needs_review" && count ? "rounded-sm bg-warning px-1.5 font-semibold text-foreground tabular-nums dark:text-warning-foreground" : "text-muted-foreground tabular-nums"}>{count}</span>
            </Link>
          ))}
        </nav>
        <div className="ml-auto hidden md:block">
          <Popover open={!isMobile && open} onOpenChange={setOpen}>
            <PopoverTrigger render={trigger} />
            <PopoverContent align="end" className="dashboard-form w-80 rounded-md">{form}</PopoverContent>
          </Popover>
        </div>
        <div className="md:hidden">
          <ResponsiveDialog title="Ticket filters" trigger={trigger} onOpenChange={setOpen} open={isMobile && open}>{form}</ResponsiveDialog>
        </div>
      </div>
      {chips.length > 0 && <div className="flex flex-wrap gap-2" aria-label="Active filters">
        {chips.map(({ key, text, href }) => (
          <Link key={key} href={href} scroll={false} aria-label={"Remove " + text + " filter"}
            className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-md border px-2.5 text-[13px]">
            <span className="truncate">{text}</span><X className="size-3.5 shrink-0" />
          </Link>
        ))}
      </div>}
    </div>
  );
}
