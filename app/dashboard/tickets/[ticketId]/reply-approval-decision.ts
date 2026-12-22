import { replyDocumentFromText, type ReplyDocument } from "@/lib/mail/reply-document";

export function replyApprovalDecision(proposal: string, document: ReplyDocument): "approve" | "edit" {
  return JSON.stringify(document) === JSON.stringify(replyDocumentFromText(proposal)) ? "approve" : "edit";
}
