"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ConfirmationIllustration } from "@/components/brand/illustrations";
import { Field, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { CATEGORY_HINTS, REQUEST_LIMITS, type RequestErrors, type RequestField } from "@/lib/public-requests/fields";

export function SupportRequestForm({ token }: { token: string }) {
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<RequestErrors>({});
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<{ reference: string; email: string } | null>(null);
  const confirmation = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusNameAfterReset = useRef(false);

  useEffect(() => {
    if (receipt) confirmation.current?.focus();
    else if (focusNameAfterReset.current) {
      nameInput.current?.focus();
      focusNameAfterReset.current = false;
    }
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
      <div className="mx-auto mt-[clamp(30px,12vh,115px)] flex max-w-[440px] flex-col items-center gap-3 text-center" role="status">
        <ConfirmationIllustration className="mb-3" />
        <h2 ref={confirmation} tabIndex={-1} className="font-heading text-[34px] leading-tight font-extrabold tracking-tight">We have your message</h2>
        <p className="break-all text-lg text-muted-foreground">We&apos;ll reply to {receipt.email}. Replies to that email go to the same request.</p>
        <p>Ticket reference <strong>{receipt.reference}</strong></p>
        <Button className="mt-3 min-h-12" variant="outline" onClick={() => {
          focusNameAfterReset.current = true;
          setReceipt(null);
        }}>Submit another issue</Button>
      </div>
    );
  }

  const attributes = (name: RequestField) => ({
    id: name,
    name,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? name + "-error" : undefined,
  });
  const fieldError = (name: RequestField) => errors[name] &&
    <FieldError id={name + "-error"}>{errors[name]}</FieldError>;

  return (
    <form onSubmit={submit} aria-busy={pending} className="support-request mx-auto max-w-[640px]">
      <input type="hidden" name="token" value={token} />
      <div hidden aria-hidden="true">
        <label htmlFor="website">Website</label>
        <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>
      <FieldGroup className="gap-[22px]">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={!!errors.name} className="min-w-0 gap-1.5">
            <FieldLabel htmlFor="name">Name</FieldLabel>
            <Input {...attributes("name")} ref={nameInput} required maxLength={REQUEST_LIMITS.name} autoComplete="name" />
            {fieldError("name")}
          </Field>
          <Field data-invalid={!!errors.email} className="min-w-0 gap-1.5">
            <FieldLabel htmlFor="email">Work email</FieldLabel>
            <Input {...attributes("email")} type="email" required maxLength={REQUEST_LIMITS.email} autoComplete="email" />
            {fieldError("email")}
          </Field>
        </div>
        <Field data-invalid={!!errors.organisation} className="gap-1.5">
          <FieldLabel htmlFor="organisation">Organisation <span className="font-normal text-muted-foreground">(optional)</span></FieldLabel>
          <Input {...attributes("organisation")} maxLength={REQUEST_LIMITS.organisation} autoComplete="organization" />
          {fieldError("organisation")}
        </Field>
        <FieldSet data-invalid={!!errors.category} className="gap-2">
          <FieldLegend>What is it about?</FieldLegend>
          <div className="flex flex-wrap gap-2">
            {CATEGORY_HINTS.map((hint, index) => (
              <label key={hint} className="relative inline-flex cursor-pointer">
                <input {...attributes("category")} id={"category-" + index} type="radio" value={hint} required className="peer absolute inset-0 size-full cursor-pointer opacity-0" />
                <span className="inline-flex min-h-11 items-center rounded-full border border-form-edge px-4 text-[15px] peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring">
                  {hint}
                </span>
              </label>
            ))}
          </div>
          {fieldError("category")}
        </FieldSet>
        <Field data-invalid={!!errors.subject} className="gap-1.5">
          <FieldLabel htmlFor="subject">Subject</FieldLabel>
          <Input {...attributes("subject")} required maxLength={REQUEST_LIMITS.subject} />
          {fieldError("subject")}
        </Field>
        <Field data-invalid={!!errors.description} className="gap-1.5">
          <FieldLabel htmlFor="description">Describe the issue</FieldLabel>
          <Textarea {...attributes("description")} required minLength={20} maxLength={REQUEST_LIMITS.description} rows={5} className="min-h-36 resize-y" />
          {fieldError("description")}
        </Field>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" disabled={pending} size="lg" className="min-h-[50px] self-start">
          {pending ? "Sending…" : "Submit issue"}
        </Button>
      </FieldGroup>
    </form>
  );
}
