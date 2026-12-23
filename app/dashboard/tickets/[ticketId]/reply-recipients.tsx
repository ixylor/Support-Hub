"use client";

import { useEffect, useId, useState } from "react";
import { X } from "lucide-react";
import { RecipientBadge } from "@/components/recipient-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { includesRecipient, isEmailAddress, MAX_REPLY_RECIPIENTS, validateReplyRecipients, type RecipientDefaults, type ReplyRecipients } from "@/lib/mail/recipients";

export function useReplyRecipients(ticketId: string, requester: string, enabled: boolean, revision?: string) {
  const [loaded, setLoaded] = useState<{ key: string; defaults: RecipientDefaults } | null>(null);
  const [edited, setEdited] = useState<ReplyRecipients | null>(null);
  const [inputs, setInputs] = useState({ to: "", cc: "" });
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([ticketId, requester, revision, attempt]);
  const loading = enabled && loaded?.key !== key;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const fallback = { to: [{ address: requester }], cc: [] };
    async function load() {
      try {
        const response = await fetch("/api/tickets/" + ticketId + "/reply", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Could not load recipients.");
        const defaults: RecipientDefaults = await response.json();
        if (!controller.signal.aborted) setLoaded({ key, defaults });
      } catch {
        if (!controller.signal.aborted) setLoaded({ key, defaults: { recipients: fallback, unavailable: true } });
      }
    }
    void load();
    return () => controller.abort();
  }, [ticketId, requester, enabled, key]);
  const recipients = edited ?? loaded?.defaults.recipients ?? { to: [{ address: requester }], cc: [] };
  const pendingAddress = Boolean(inputs.to || inputs.cc);
  return {
    recipients, edited: edited !== null || pendingAddress, setEdited, inputs, setInputs, loading, unavailable: loaded?.defaults.unavailable,
    reason: loading ? "Loading recipients." : pendingAddress ? "Add or clear the address you typed."
      : validateReplyRecipients(recipients) ? undefined : "Enter valid recipients and at least one To address.",
    retry: () => { setEdited(null); setInputs({ to: "", cc: "" }); setAttempt((value) => value + 1); },
  };
}

export function ReplyRecipientFields({ selection, requester, requesterName, mailboxAddress, disabled }: {
  selection: ReturnType<typeof useReplyRecipients>;
  requester: string;
  requesterName?: string;
  mailboxAddress: string;
  disabled: boolean;
}) {
  const { recipients, setEdited, inputs, setInputs, unavailable, loading, retry } = selection;
  const prefix = useId();
  const [editing, setEditing] = useState(false);
  const [errors, setErrors] = useState({ to: "", cc: "" });
  const all = [...recipients.to, ...recipients.cc];
  const mustEdit = Boolean((unavailable && !loading) || !validateReplyRecipients(recipients) || inputs.to || inputs.cc);
  const expanded = editing || mustEdit;
  const labelClass = "w-5 shrink-0 text-xs font-medium text-muted-foreground";

  function add(line: keyof ReplyRecipients) {
    const address = inputs[line].trim();
    let error = "";
    if (!isEmailAddress(address) || /[\r\n]/.test(inputs[line])) error = "Enter a valid email address.";
    else if (all.some((person) => person.address.toLowerCase() === address.toLowerCase())) error = "This address is already included.";
    else if (all.length >= MAX_REPLY_RECIPIENTS) error = "The recipient limit is 50.";
    setErrors({ ...errors, [line]: error });
    if (error) return;
    setEditing(true);
    setEdited({ ...recipients, [line]: [...recipients[line], { address }] });
    setInputs({ ...inputs, [line]: "" });
  }
  return <div role="group" aria-label="Reply recipients" className="@container grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2">
    <div id={prefix} className={cn("grid min-w-0 gap-x-3 gap-y-1", !expanded && "md:grid-cols-2")}>
      {(["to", "cc"] as const).map((line) => {
        const label = line === "to" ? "To" : "Cc";
        const id = prefix + line;
        const people = recipients[line];
        const preview = expanded ? people : people.slice(0, 2);
        return <div key={line} className="min-w-0">
          <div className={cn("flex min-h-6 min-w-0 items-center gap-1", expanded && "flex-wrap")}>
            {expanded
              ? <label htmlFor={id} className={labelClass}>{label}</label>
              : <span className={labelClass}>{label}</span>}
            {preview.map((person, index) => (
              <span key={person.address} className={cn("flex min-w-0", !expanded && index === 1 && "hidden @[42rem]:flex")}>
                <RecipientBadge
                  person={person.address.toLowerCase() === requester.toLowerCase() && !person.name ? { ...person, name: requesterName } : person}
                  customer={requester} mailboxAddress={mailboxAddress}
                  remove={expanded && <Button type="button" variant="ghost" size="icon-xs" disabled={disabled || loading}
                    aria-label={"Remove " + person.address + " from " + label}
                    onClick={() => {
                      setEditing(true);
                      setEdited({ ...recipients, [line]: people.filter(({ address }) => address !== person.address) });
                    }}><X /></Button>} />
              </span>
            ))}
            {!expanded && people.length > 1 && <Badge variant="outline" className="@[42rem]:hidden">
              +{people.length - 1}<span className="sr-only"> more {label} recipients</span>
            </Badge>}
            {!expanded && people.length > 2 && <Badge variant="outline" className="hidden @[42rem]:inline-flex">
              +{people.length - 2}<span className="sr-only"> more {label} recipients</span>
            </Badge>}
            {!expanded && people.length === 0 && <span className="text-xs text-muted-foreground">—</span>}
            {expanded && <>
              <Input id={id} aria-label={"Add " + label + " address"} aria-invalid={!!errors[line]} type="email" placeholder="Add"
                value={inputs[line]} disabled={disabled || loading} className="h-7 w-28 text-xs"
                onChange={(event) => {
                  setInputs({ ...inputs, [line]: event.target.value });
                  setErrors({ ...errors, [line]: "" });
                }} onKeyDown={(event) => {
                  if (event.key === "Enter") { event.preventDefault(); add(line); }
                }} />
              {inputs[line] && <Button type="button" variant="ghost" size="xs" disabled={disabled || loading}
                aria-label={"Add to " + label} onClick={() => add(line)}>Add</Button>}
            </>}
          </div>
          {expanded && errors[line] && <p role="alert" className="text-xs text-destructive">{errors[line]}</p>}
        </div>;
      })}
    </div>
    <Button type="button" variant="ghost" size="xs" className="self-start text-muted-foreground"
      aria-controls={prefix} aria-expanded={expanded} disabled={disabled || loading || mustEdit}
      onClick={() => setEditing(!expanded)}>{expanded ? "Done" : "Edit"}</Button>
    {unavailable && !loading && <div className="col-span-2 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <p>Other people on the email could not be loaded.</p>
      <Button type="button" variant="outline" size="xs" disabled={disabled} onClick={retry}>Try again</Button>
    </div>}
  </div>;
}

export function ReplyRecipientWarning({ recipients, requester, requesterName }: {
  recipients: ReplyRecipients;
  requester: string;
  requesterName?: string;
}) {
  if (includesRecipient(recipients, requester)) return null;
  const message = `${requesterName || requester} won't receive this reply.`;
  return <p role="alert" title={message} className="flex min-w-0 shrink-0 gap-1 rounded-sm bg-warning-subtle px-2 py-1 text-xs text-warning-foreground">
    <span className="truncate">{requesterName || requester}{" "}</span>
    <span className="shrink-0 whitespace-nowrap">won&apos;t receive this reply.</span>
  </p>;
}
