export type MailboxBadgeMailbox = {
  id: string;
  address: string;
  authMode: "delegated" | "application";
  delegatedVia: string | null;
  sendMode: "send" | "draft";
  status: "active" | "disconnected" | "error";
};
