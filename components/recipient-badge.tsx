"use client";

import { useId, useState, type ReactNode } from "react";
import { RiAlertLine, RiBuildingLine, RiEarthLine, RiUserHeartLine } from "@remixicon/react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { emailDomain, type MailAddress } from "@/lib/mail/recipients";

const kinds = {
  customer: { label: "Customer", Icon: RiUserHeartLine },
  colleague: { label: "Colleague", Icon: RiBuildingLine },
  external: { label: "External", Icon: RiEarthLine },
} as const;

export function RecipientBadge({ person, customer, mailboxAddress, remove }: {
  person: MailAddress;
  customer: string;
  mailboxAddress: string;
  remove?: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const { address, name } = person;
  const kind = address.toLowerCase() === customer.toLowerCase() ? "customer"
    : emailDomain(address) === emailDomain(mailboxAddress) ? "colleague" : "external";
  const { Icon, label } = kinds[kind];
  const display = name || address;

  return <span className="inline-flex min-w-0 max-w-full items-center">
    <Tooltip open={open} onOpenChange={setOpen} triggerId={id}>
      <TooltipTrigger id={id} closeOnClick={false} delay={200}
        aria-label={`${display} (${label})`}
        aria-describedby={open ? id + "-address" : undefined}
        onClick={() => setOpen(true)}
        render={<Badge variant={kind} className="min-w-0 max-w-full shrink text-xs" render={<button type="button" />} />}
      >
        <Icon aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 truncate">{display}</span>
        <span aria-hidden="true" className="hidden shrink-0 sm:inline">{label}</span>
      </TooltipTrigger>
      <TooltipContent id={id + "-address"} role="tooltip">
        <span className="wrap-anywhere">{address}</span>
      </TooltipContent>
    </Tooltip>
    {remove}
  </span>;
}

export function CustomerNotIncludedBadge() {
  return <Badge variant="warning" className="max-w-full whitespace-normal text-xs">
    <RiAlertLine aria-hidden="true" />
    Customer not included
  </Badge>;
}
