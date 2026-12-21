import { randomUUID } from "node:crypto";
import { getAccessToken } from "@/lib/mailbox/access-token";
import type { MailboxConnection } from "@/lib/mailbox/connection";
import { graphMailboxUrl, graphRequest, IMMUTABLE_ID_PREFER, verifyMicrosoftMailbox } from "@/lib/ingestion/providers/microsoft-graph";
import { textToEmailHtml } from "../text-to-html";
import type { MailTransport } from "../transport";

export function createMicrosoftGraphTransport(connection: MailboxConnection): MailTransport {
  return {
    async send(message) {
      if (!message.replyToProviderMessageId) {
        throw new Error("Cannot send a Microsoft 365 reply without its original message id.");
      }

      const token = await getAccessToken(connection);
      const action = connection.sendMode === "draft" ? "createReply" : "reply";
      const path = `/messages/${encodeURIComponent(message.replyToProviderMessageId)}/${action}`;
      const response = await graphRequest(graphMailboxUrl(connection.mailboxAddress, path), token, action, {
        method: "POST",
        headers: { "Content-Type": "application/json", Prefer: IMMUTABLE_ID_PREFER },
        body: JSON.stringify({ comment: textToEmailHtml(message.bodyText) }),
      });
      if (action === "createReply") {
        const draft = await response.json() as { id?: string };
        if (!draft.id) throw new Error("Microsoft Graph returned a draft without a message id.");
        return { providerMessageId: draft.id, messageIdHeader: null, delivery: "drafted" };
      }

      // Graph accepts the reply asynchronously and returns no message body.
      return { providerMessageId: `graph-sent-${randomUUID()}`, messageIdHeader: null, delivery: "sent" };
    },

    async verify() {
      await verifyMicrosoftMailbox(await getAccessToken(connection), connection.mailboxAddress);
    },
  };
}
