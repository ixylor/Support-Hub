"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { CATEGORY_HINTS, REQUEST_LIMITS, type RequestErrors, type RequestField } from "@/lib/public-requests/fields";

const fieldClass = "min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-ring aria-invalid:border-destructive sm:text-sm";

export function SupportRequestForm({ token }: { token: string }) {
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<RequestErrors>({});
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<{ reference: string; email: string } | null>(null);
  const confirmation = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (receipt) confirmation.current?.focus();
  }, [receipt]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setPending(true);
    setErrors({});
    setError("");
    try {
      const response = await fetch("/api/public/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await response.json();
      if (response.ok) {
        setReceipt({ reference: result.reference, email: String(data.email).trim().toLowerCase() });
      } else {
        setErrors(result.fields ?? {});
        setError(result.error);
      }
    } catch {
      setError("We couldn't submit your issue. Try again or email support@imeld.ai.");
    } finally {
      setPending(false);
    }
  }

  if (receipt) {
    return (
      <div className="space-y-2" role="status">
        <h3 ref={confirmation} tabIndex={-1} className="font-semibold">Request received</h3>
        <p>Ticket reference <strong>{receipt.reference}</strong></p>
        <p className="break-words">We&apos;ll reply to {receipt.email}. Replies to that email go to the same request.</p>
      </div>
    );
  }

  const attributes = (name: RequestField) => ({
    id: name,
    name,
    className: fieldClass,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? name + "-error" : undefined,
  });
  const fieldError = (name: RequestField) => errors[name] &&
    <p id={name + "-error"} className="text-sm text-destructive">{errors[name]}</p>;

  return (
    <form onSubmit={submit} aria-busy={pending} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      <div hidden aria-hidden="true">
        <label htmlFor="website">Website</label>
        <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <label htmlFor="name" className="block text-sm font-medium">Name</label>
          <input {...attributes("name")} required maxLength={REQUEST_LIMITS.name} autoComplete="name" />
          {fieldError("name")}
        </div>
        <div className="min-w-0 space-y-1.5">
          <label htmlFor="email" className="block text-sm font-medium">Work email</label>
          <input {...attributes("email")} type="email" required maxLength={REQUEST_LIMITS.email} autoComplete="email" />
          {fieldError("email")}
        </div>
      </div>
      <div className="space-y-1.5">
        <label htmlFor="organisation" className="block text-sm font-medium">Organisation <span className="text-muted-foreground">(optional)</span></label>
        <input {...attributes("organisation")} maxLength={REQUEST_LIMITS.organisation} autoComplete="organization" />
        {fieldError("organisation")}
      </div>
      <div className="space-y-1.5">
        <label htmlFor="subject" className="block text-sm font-medium">Subject</label>
        <input {...attributes("subject")} required maxLength={REQUEST_LIMITS.subject} />
        {fieldError("subject")}
      </div>
      <div className="space-y-1.5">
        <label htmlFor="description" className="block text-sm font-medium">Describe the issue</label>
        <textarea {...attributes("description")} required minLength={20} maxLength={REQUEST_LIMITS.description} rows={5} />
        {fieldError("description")}
      </div>
      <div className="space-y-1.5">
        <label htmlFor="category" className="block text-sm font-medium">Category hint</label>
        <select {...attributes("category")} required defaultValue="">
          <option value="" disabled>Choose a category</option>
          {CATEGORY_HINTS.map((hint) => <option key={hint}>{hint}</option>)}
        </select>
        {fieldError("category")}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={pending} className="min-h-11 w-full sm:w-auto">
        {pending ? "Sending…" : "Submit issue"}
      </Button>
    </form>
  );
}
