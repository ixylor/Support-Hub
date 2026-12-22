import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

const colors = [
  "bg-avatar-1 text-avatar-1-ink",
  "bg-avatar-2 text-avatar-2-ink",
  "bg-avatar-3 text-avatar-3-ink",
  "bg-avatar-4 text-avatar-4-ink",
  "bg-avatar-5 text-avatar-5-ink",
  "bg-avatar-6 text-avatar-6-ink",
];

export function TicketAvatar({ name, email, className }: { name?: string | null; email: string; className?: string }) {
  const initials = name?.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("") || email.slice(0, 2);
  const index = Array.from(email.toLowerCase()).reduce((sum, char) => sum + char.codePointAt(0)!, 0) % colors.length;
  return (
    <Avatar aria-hidden="true" className={cn("shrink-0", className)}>
      <AvatarFallback className={cn("text-[13px] font-bold", colors[index])}>{initials.toUpperCase()}</AvatarFallback>
    </Avatar>
  );
}
