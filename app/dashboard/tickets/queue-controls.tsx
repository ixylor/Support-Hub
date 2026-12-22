"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SlidersHorizontal, X } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { ResponsiveDialog } from "@/components/dashboard/responsive-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { FOLDERS, ticketHref, type FilterField, type Folder } from "@/lib/tickets/inbox";

export function QueueControls({ queue, fields, filters, query, isAdmin }: {
  queue: Folder;
  fields: FilterField[];
  filters: Record<string, string>;
  query: URLSearchParams;
  isAdmin: boolean;
}) {
  const router = useRouter();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);

  function normalizedParams() {
    const next = new URLSearchParams(query);
    next.delete("filter");
    next.set("queue", queue);
    for (const [key, value] of Object.entries(filters)) next.set(key, value);
    return next;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next = normalizedParams();
    for (const { key } of fields) {
      const value = data.get(key);
      if (typeof value === "string" && value) next.set(key, value);
      else next.delete(key);
    }
    const folder = String(data.get("queue"));
    const statusChanged = next.has("status") && next.get("status") !== (filters.status ?? null);
    const showFiledChanged = next.has("showTriagedOut") && !filters.showTriagedOut;
    next.set("queue", statusChanged || showFiledChanged ? "all" : folder);
    setOpen(false);
    router.push(ticketHref(next), { scroll: false });
  }

  const form = (
    <form key={query.toString()} onSubmit={submit}>
      <FieldGroup className="grid grid-cols-2 gap-3">
        <Field className="col-span-2 min-w-0 gap-1">
          <FieldLabel htmlFor="filter-queue">Ticket queue</FieldLabel>
          <NativeSelect id="filter-queue" name="queue" defaultValue={queue} className="evergreen-select w-full">
            {FOLDERS.filter(({ value }) => isAdmin || value !== "triaged_out").map(({ value, label }) =>
              <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
          </NativeSelect>
        </Field>
        {fields.map(({ key, label, options }) => (
          <Field key={key} className="min-w-0 gap-1">
            <FieldLabel htmlFor={"filter-" + key}>{label}</FieldLabel>
            <NativeSelect id={"filter-" + key} name={key} defaultValue={filters[key] || ""} className="evergreen-select w-full">
              <NativeSelectOption value="">Any</NativeSelectOption>
              {options.map(([value, text]) => <NativeSelectOption key={value} value={value}>{text}</NativeSelectOption>)}
            </NativeSelect>
          </Field>
        ))}
        <Button className="col-span-2" type="submit">Apply filters</Button>
      </FieldGroup>
    </form>
  );
  const trigger = <Button size="sm" variant="outline"><SlidersHorizontal data-icon="inline-start" /> Filters</Button>;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {isMobile
        ? <ResponsiveDialog title="Ticket filters" trigger={trigger} onOpenChange={setOpen} open={open}>{form}</ResponsiveDialog>
        : <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger render={trigger} />
            <PopoverContent className="dashboard-form w-80 rounded-md">{form}</PopoverContent>
          </Popover>}
      {fields.map(({ key, options }) => {
        const option = options.find(([value]) => value === filters[key]);
        if (!option) return null;
        const next = normalizedParams();
        next.delete(key);
        return (
          <Link key={key} href={ticketHref(next)} scroll={false} aria-label={"Remove " + option[1] + " filter"}
            className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-md border border-input px-2.5 text-[13px] md:min-h-8">
            <span className="truncate">{option[1]}</span><X className="size-3.5 shrink-0" />
          </Link>
        );
      })}
    </div>
  );
}
