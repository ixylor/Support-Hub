import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { mailboxBadgeColor } from "@/lib/mailbox/badge";
import type { MailboxBadgeMailbox } from "@/lib/mailbox/types";

export function MailboxBadge({ mailbox, className = "", compact = false }: { mailbox: MailboxBadgeMailbox; className?: string; compact?: boolean }) {
  const [localPart, ...domainParts] = mailbox.address.split("@");
  const domain = domainParts.length ? `@${domainParts.join("@")}` : "";
  const kind = mailbox.delegatedVia ? `Shared mailbox via ${mailbox.delegatedVia}` : "Personal mailbox";
  const replyMode = mailbox.sendMode === "draft" ? "Save as draft" : "Send";
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger render={<span className={`inline-flex min-w-0 items-center gap-1.5 text-left ${className}`} />}>
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${mailboxBadgeColor(mailbox.id)}`} />
          <span data-testid="ticket-mailbox" title={mailbox.address} className="min-w-0 truncate"><span className="font-semibold text-foreground">{localPart}</span><span className="text-muted-foreground">{compact && domain ? "@" : domain}</span></span>
        </TooltipTrigger>
        <TooltipContent><span>{mailbox.address} · {kind} · {replyMode}</span></TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
