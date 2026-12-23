export type MailAddress = { address: string; name?: string };
export type ReplyRecipients = { to: MailAddress[]; cc: MailAddress[] };
export type MessageRecipients = ReplyRecipients & { from: MailAddress | null; replyTo: MailAddress[] };
export type RecipientDefaults = { recipients: ReplyRecipients; unavailable: boolean };

export const MAX_REPLY_RECIPIENTS = 50;

export function isEmailAddress(address: string) {
  const [local] = address.split("@");
  return address.length <= 254 && local.length <= 64 &&
    /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(address) &&
    !/\s/.test(address);
}

export function emailDomain(address: string) {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

export function includesRecipient(recipients: ReplyRecipients, email: string) {
  const address = email.toLowerCase();
  return recipients.to.some((person) => person.address.toLowerCase() === address) ||
    recipients.cc.some((person) => person.address.toLowerCase() === address);
}

export function canReadMessageRecipients(providerMessageId: string) {
  return !providerMessageId.startsWith("web-") && !providerMessageId.startsWith("graph-sent-");
}

export function displayRecipients({ to, cc }: ReplyRecipients, direction: "inbound" | "outbound", own: ReadonlySet<string>): ReplyRecipients {
  if (direction === "outbound") return { to, cc };
  const isOther = ({ address }: MailAddress) => !own.has(address.toLowerCase());
  return { to: to.filter(isOther), cc: cc.filter(isOther) };
}

export function validateReplyRecipients(value: unknown): ReplyRecipients | null {
  if (!value || typeof value !== "object") return null;
  const { to, cc } = value as Record<string, unknown>;
  if (!Array.isArray(to) || !Array.isArray(cc) || to.length === 0 || to.length + cc.length > MAX_REPLY_RECIPIENTS) return null;
  const seen = new Set<string>();
  function read(list: unknown[]) {
    const result: MailAddress[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") return null;
      const { address, name } = item as Record<string, unknown>;
      if (typeof address !== "string" || !isEmailAddress(address)) return null;
      if (name !== undefined && (typeof name !== "string" || name.length > 256 || /[\r\n\u0085\u2028\u2029]/.test(name))) return null;
      const key = address.toLowerCase();
      if (seen.has(key)) return null;
      seen.add(key);
      result.push({ address, ...(typeof name === "string" && { name }) });
    }
    return result;
  }
  const toList = read(to);
  const ccList = read(cc);
  return toList && ccList ? { to: toList, cc: ccList } : null;
}

export function defaultReplyRecipients(
  ticket: { requesterEmail: string; source: "email" | "web"; mailboxAddress: string },
  thread: ReadonlyArray<{ direction: string; recipients: MessageRecipients | null }>,
  connectedAddresses: readonly string[],
): ReplyRecipients {
  const customer = { address: ticket.requesterEmail };
  const to: MailAddress[] = [];
  const cc: MailAddress[] = [];
  if (ticket.source === "web") return { to: [customer], cc };
  const inbound = thread.findLast(({ direction }) => direction === "inbound")?.recipients;
  const latest = thread.at(-1)?.recipients;

  const seen = new Set([ticket.mailboxAddress, ...connectedAddresses].map((address) => address.toLowerCase()));
  const domain = emailDomain(ticket.mailboxAddress);
  function add(list: MailAddress[], person: MailAddress) {
    const key = person.address.toLowerCase();
    if (seen.has(key) || !isEmailAddress(key) || /^(?:no[._-]?reply|do[._-]?not[._-]?reply)(?:[+._-]|@)/.test(key)) return;
    seen.add(key);
    const name = person.name?.replace(/[\r\n\u0085\u2028\u2029]+/g, " ").trim().slice(0, 256);
    list.push({ address: person.address, ...(name && { name }) });
  }
  add(to, customer);
  for (const person of inbound?.replyTo.length ? inbound.replyTo : inbound?.from ? [inbound.from] : []) {
    const colleague = emailDomain(person.address) === domain;
    add(colleague ? cc : to, person);
  }
  const customerLeftOut = latest !== inbound && latest && !includesRecipient(latest, ticket.requesterEmail);
  for (const message of customerLeftOut ? [inbound, latest] : [latest]) {
    for (const person of [...(message?.to ?? []), ...(message?.cc ?? [])]) add(cc, person);
  }
  if (!to.length) {
    const fallback = cc.shift();
    to.push(fallback ?? customer);
  }
  return { to, cc };
}
