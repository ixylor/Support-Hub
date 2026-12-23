import { getAccessToken } from "@/lib/mailbox/access-token";
import type { MailboxConnection } from "@/lib/mailbox/connection";
import { MailboxRequestError } from "@/lib/mailbox/errors";
import { graphMailboxUrl, graphRequest, IMMUTABLE_ID_PREFER, verifyMicrosoftMailbox } from "@/lib/ingestion/providers/microsoft-graph";
import { textToEmailHtml } from "../text-to-html";
import { ReplyDraftUnconfirmedError, ReplyPreparationError, type MailTransport } from "../transport";
import { validateReplyRecipients, type MailAddress } from "../recipients";

const recipientList = (people: MailAddress[]) => people.map((emailAddress) => ({ emailAddress }));
const messagePath = (id: string) => "/messages/" + encodeURIComponent(id);
type GraphDraft = { id?: string; conversationId?: string; internetMessageId?: string };

async function createDraft(url: string, token: string, headers: HeadersInit, body: object): Promise<GraphDraft> {
  try {
    const response = await graphRequest(url, token, "create reply draft", {
      method: "POST", headers, body: JSON.stringify(body),
    });
    const draft = await response.json() as GraphDraft;
    if (!draft?.id) throw new Error("The draft response did not include a message id.");
    return draft;
  } catch (cause) {
    if (cause instanceof MailboxRequestError && cause.status < 500) throw cause;
    throw new ReplyDraftUnconfirmedError("The mailbox may have created a draft. Check Drafts before trying again.", { cause });
  }
}

async function replyCandidates(token: string, mailbox: string, conversationId: string) {
  const query = new URLSearchParams({
    "$filter": "conversationId eq '" + conversationId.replaceAll("'", "''") + "' and isDraft eq false",
    "$select": "id,sentDateTime,receivedDateTime",
    "$top": "100",
  });
  let url: string | undefined = graphMailboxUrl(mailbox, "/messages?" + query);
  const messages: Array<{ id: string; sentDateTime?: string; receivedDateTime?: string }> = [];
  const pages = new Set<string>();
  while (url) {
    if (pages.has(url) || new URL(url).origin !== "https://graph.microsoft.com") {
      throw new ReplyPreparationError("Could not read the messages in this conversation.");
    }
    pages.add(url);
    const response = await graphRequest(url, token, "find reply message", { headers: { Prefer: IMMUTABLE_ID_PREFER } });
    const page = await response.json() as { value: typeof messages; "@odata.nextLink"?: string };
    messages.push(...page.value);
    url = page["@odata.nextLink"];
  }
  const timestamp = (message: (typeof messages)[number]) =>
    Math.max(Date.parse(message.sentDateTime ?? "") || 0, Date.parse(message.receivedDateTime ?? "") || 0);
  return messages.sort((a, b) => timestamp(b) - timestamp(a)).map(({ id }) => id);
}

export function createMicrosoftGraphTransport(connection: MailboxConnection): MailTransport {
  return {
    async send(message) {
      if (!validateReplyRecipients(message)) throw new ReplyPreparationError("Enter valid recipients and at least one To address.");
      let draft: GraphDraft | undefined;
      let token: string;
      const url = (path: string) => graphMailboxUrl(connection.mailboxAddress, path);
      const immutable = { Prefer: IMMUTABLE_ID_PREFER };
      const json = { ...immutable, "Content-Type": "application/json" };
      const recipients = { toRecipients: recipientList(message.to), ccRecipients: recipientList(message.cc) };
      const content = message.bodyHtml ?? textToEmailHtml(message.bodyText);
      const delivery = connection.sendMode === "draft" ? "drafted" : "sent";
      try {
        token = await getAccessToken(connection);
      } catch (cause) {
        throw new ReplyPreparationError("Could not access the mailbox. Try again.", { cause });
      }
      try {
        if (message.initialWebReply) {
          draft = await createDraft(url("/messages"), token, json, {
            ...recipients, subject: message.subject, body: { contentType: "HTML", content },
          });
        } else {
          if (!message.threadId) throw new ReplyPreparationError("The ticket has no mailbox conversation.");
          const ids = await replyCandidates(token, connection.mailboxAddress, message.threadId);
          for (const id of new Set(ids)) {
            if (id.startsWith("web-") || id.startsWith("graph-sent-")) continue;
            try {
              draft = await createDraft(url(messagePath(id) + "/createReplyAll"), token, json, { comment: content });
              break;
            } catch (error) {
              if (!(error instanceof MailboxRequestError && error.status === 404)) throw error;
            }
          }
        }
        if (!draft?.id || !draft.conversationId) throw new ReplyPreparationError("Could not find a message to reply to in the mailbox.");
        if (!message.initialWebReply && draft.conversationId !== message.threadId) {
          throw new ReplyPreparationError("The draft opened in a different conversation. Try again.");
        }
        if (!message.initialWebReply) {
          const patched = await graphRequest(url(messagePath(draft.id)), token, "update reply recipients", {
            method: "PATCH", headers: json, body: JSON.stringify({ ...recipients, bccRecipients: [] }),
          });
          if (patched.status === 200) {
            const updated = await patched.json() as { conversationId?: string };
            if (updated.conversationId && updated.conversationId !== message.threadId) {
              throw new ReplyPreparationError("The draft opened in a different conversation. Try again.");
            }
          }
        }
        if (delivery === "sent") {
          await message.onReadyToSend?.({
            providerMessageId: draft.id,
            providerThreadId: draft.conversationId,
            messageIdHeader: draft.internetMessageId || null,
            delivery: "drafted",
          });
        }
      } catch (cause) {
        if (draft?.id) {
          try {
            await graphRequest(url(messagePath(draft.id)), token, "delete reply draft", {
              method: "DELETE", headers: immutable,
            });
          } catch (cleanupError) {
            if (!(cleanupError instanceof MailboxRequestError && cleanupError.status === 404)) {
              throw new ReplyDraftUnconfirmedError("Could not remove the reply draft. Check Drafts before trying again.", { cause: cleanupError });
            }
          }
        }
        if (cause instanceof ReplyPreparationError || cause instanceof ReplyDraftUnconfirmedError) throw cause;
        throw new ReplyPreparationError("Could not prepare the reply in the mailbox. Try again.", { cause });
      }

      if (delivery === "sent") {
        await graphRequest(url(messagePath(draft.id) + "/send"), token, "send reply", {
          method: "POST", headers: immutable,
        });
      }
      return {
        providerMessageId: draft.id,
        ...(message.initialWebReply && { providerThreadId: draft.conversationId }),
        messageIdHeader: draft.internetMessageId || null,
        delivery,
      };
    },

    async verify() {
      await verifyMicrosoftMailbox(await getAccessToken(connection), connection.mailboxAddress);
    },
  };
}
