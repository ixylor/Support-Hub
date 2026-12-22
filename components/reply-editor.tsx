"use client";

import dynamic from "next/dynamic";
import { cn } from "cn";
import type { ReplyDocument } from "@/lib/mail/reply-document";

export type ReplyEditorProps = {
  label: "Reply" | "Manual reply";
  placeholder: string;
  document: ReplyDocument;
  readOnly: boolean;
  onChange: (document: ReplyDocument) => void;
};

export const replyToolbarHeight = "h-16 md:h-12";

const Editor = dynamic(() => import("./reply-editor-input"), {
  ssr: false,
  loading: () => <div aria-hidden="true" className={cn(replyToolbarHeight, "border-b bg-muted")} />,
});

export function ReplyEditor(props: ReplyEditorProps) {
  return (
    <div className={cn(
      "flex min-w-0 shrink-0 flex-col overflow-hidden rounded-lg border border-form-edge bg-background text-foreground",
      props.label === "Reply" ? "h-[45dvh] md:h-[clamp(7.5rem,20dvh,15rem)]" : "h-[clamp(7.5rem,20dvh,11rem)]",
    )}>
      <Editor {...props} />
    </div>
  );
}
