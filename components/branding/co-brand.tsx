import { ImeldLogo } from "@/components/brand/imeld-logo";
import { cn } from "@/lib/utils";
import { Logo } from "./logo";

export function CoBrand({ className }: { className?: string }) {
  return (
    <div role="img" aria-label="Support by Imeld" className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <Logo size="sm" className="shrink-0 whitespace-nowrap" />
      <span aria-hidden="true" className="text-muted-foreground">×</span>
      <ImeldLogo className="h-[18px] w-[67px] max-w-full shrink" />
    </div>
  );
}
