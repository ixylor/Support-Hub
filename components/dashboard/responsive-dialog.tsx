"use client";

import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export function ResponsiveDialog({ title, description, trigger, open, onOpenChange, children }: {
  title: string;
  description?: string;
  trigger?: React.ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {trigger ? <DialogTrigger render={trigger} /> : null}
      <DialogContent className="dashboard-form max-h-[85dvh] overflow-y-auto rounded-lg sm:max-w-xl max-md:inset-x-0 max-md:top-auto max-md:bottom-0 max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-b-none max-md:pb-[max(1.5rem,env(safe-area-inset-bottom))] max-md:data-open:slide-in-from-bottom max-md:data-closed:slide-out-to-bottom">
        <div className="min-w-0 space-y-2 pr-11">
          <DialogTitle className="text-xl leading-tight">{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}
