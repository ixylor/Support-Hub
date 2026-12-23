"use client";

import dynamic from "next/dynamic";
import { cn } from "cn";
import type { ReplyDocument } from "@/lib/mail/reply-document";

export type ReplyEditorProps = {
  ticketId: string;
  label: "Reply" | "Manual reply";
  placeholder: string;
  document: ReplyDocument;
  readOnly: boolean;
  emptyHelpId?: string;
  onChange: (document: ReplyDocument) => void;
};

export const replyToolbarHeight = "h-16 md:h-12";

const Editor = dynamic(() => import("./reply-editor-input"), {
  ssr: false,
  loading: () => <div aria-hidden="true" className={cn(replyToolbarHeight, "rounded-lg border bg-muted")} />,
});

export function ReplyEditor(props: ReplyEditorProps) {
  return <Editor key={props.ticketId} {...props} />;
}
