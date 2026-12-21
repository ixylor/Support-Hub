import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mailboxConnections } from "@/lib/db/schema";
import { getMicrosoftAccessToken, verifyMicrosoftMailbox } from "@/lib/ingestion/providers/microsoft-graph";
import { decryptSecret, encryptSecret } from "@/lib/secrets/crypto";
import { getAccessToken, getMicrosoftCredentials } from "./access-token";
import { isMailboxAccessError, MailboxAccessError } from "./errors";

export type MailboxConnection = typeof mailboxConnections.$inferSelect;
export type MailboxProvider = MailboxConnection["provider"];

const activeAddressIndex = "mailbox_connections_active_address";
type ConnectionWriter = Pick<typeof db, "insert">;

export class MailboxAlreadyConnectedError extends Error {
  constructor(mailboxAddress: string) {
    super(`An active connection already exists for ${mailboxAddress}.`);
    this.name = "MailboxAlreadyConnectedError";
  }
}

export function listMailboxConnections(status?: MailboxConnection["status"]): Promise<MailboxConnection[]> {
  return db.select().from(mailboxConnections)
    .where(status ? eq(mailboxConnections.status, status) : undefined)
    .orderBy(desc(mailboxConnections.createdAt));
}

export async function getMailboxConnection(id: string): Promise<MailboxConnection | null> {
  const [connection] = await db.select().from(mailboxConnections).where(eq(mailboxConnections.id, id));
  return connection ?? null;
}

export async function getActiveConnectionForMailbox(connection: MailboxConnection): Promise<MailboxConnection | null> {
  if (connection.status === "active") return connection;

  // A reconnected mailbox has a new row, while existing tickets keep their original connection ID.
  const [active] = await db.select().from(mailboxConnections).where(and(
    eq(mailboxConnections.status, "active"),
    eq(mailboxConnections.provider, connection.provider),
    sql`lower(${mailboxConnections.mailboxAddress}) = lower(${connection.mailboxAddress})`,
  ));
  return active ?? null;
}

function rethrowAddressConflict(error: unknown, address: string): never {
  const cause = error instanceof Error ? error.cause ?? error : error;
  const pgError = cause as { code?: string; constraint_name?: string } | undefined;
  if (pgError?.code === "23505" && pgError.constraint_name === activeAddressIndex) {
    throw new MailboxAlreadyConnectedError(address);
  }
  throw error;
}

async function insertConnection(
  input: typeof mailboxConnections.$inferInsert, writer: ConnectionWriter = db,
): Promise<MailboxConnection> {
  try {
    const [connection] = await writer.insert(mailboxConnections)
      .values({ ...input, mailboxAddress: input.mailboxAddress.trim(), syncCursor: new Date().toISOString() })
      .returning();
    return connection;
  } catch (error) {
    rethrowAddressConflict(error, input.mailboxAddress);
  }
}

export async function connectMicrosoftMailbox(input: {
  mailboxAddress: string;
  refreshToken: string;
  connectedByUserId: string;
}): Promise<void> {
  const { refreshToken, connectedByUserId } = input;
  const mailboxAddress = input.mailboxAddress.trim().toLowerCase();
  const encryptedRefreshToken = encryptSecret(refreshToken);
  const delegatedMicrosoft = and(eq(mailboxConnections.provider, "microsoft"), eq(mailboxConnections.authMode, "delegated"));
  try {
    await db.transaction(async (tx) => {
      const [ownMailbox] = await tx.select().from(mailboxConnections).where(and(
        delegatedMicrosoft,
        isNull(mailboxConnections.delegatedVia),
        sql`lower(${mailboxConnections.mailboxAddress}) = ${mailboxAddress}`,
      )).orderBy(sql`(${mailboxConnections.status} = 'active') DESC`, desc(mailboxConnections.createdAt))
        .limit(1).for("update");
      if (ownMailbox) {
        await tx.update(mailboxConnections).set({
          encryptedRefreshToken, connectedByUserId, status: "active", lastError: null,
          syncCursor: new Date().toISOString(),
        }).where(eq(mailboxConnections.id, ownMailbox.id));
      } else {
        await insertConnection({
          provider: "microsoft", authMode: "delegated", sendMode: "draft",
          mailboxAddress, encryptedRefreshToken, connectedByUserId,
        }, tx);
      }
      const sharedMailboxes = await tx.select().from(mailboxConnections).where(and(
        delegatedMicrosoft,
        sql`lower(${mailboxConnections.delegatedVia}) = ${mailboxAddress}`,
      )).orderBy(desc(mailboxConnections.createdAt)).for("update");
      for (const shared of sharedMailboxes) {
        const [active] = await tx.select({ id: mailboxConnections.id }).from(mailboxConnections).where(and(
          eq(mailboxConnections.provider, "microsoft"),
          eq(mailboxConnections.status, "active"),
          sql`lower(${mailboxConnections.mailboxAddress}) = lower(${shared.mailboxAddress})`,
        )).limit(1);
        await tx.update(mailboxConnections).set({
          encryptedRefreshToken: encryptSecret(refreshToken),
          ...(shared.status !== "disconnected" && (!active || active.id === shared.id)
            ? { status: "active", lastError: null } as const
            : {}),
        }).where(eq(mailboxConnections.id, shared.id));
      }
    });
  } catch (error) {
    rethrowAddressConflict(error, mailboxAddress);
  }
}

export async function addSharedMicrosoftMailbox(input: {
  mailboxAddress: string;
  connectedByUserId: string;
}): Promise<MailboxConnection> {
  const [account] = await db.select().from(mailboxConnections).where(and(
    eq(mailboxConnections.provider, "microsoft"),
    eq(mailboxConnections.authMode, "delegated"),
    eq(mailboxConnections.status, "active"),
    isNull(mailboxConnections.delegatedVia),
  )).orderBy(desc(mailboxConnections.createdAt)).limit(1);
  if (!account) throw new MailboxAccessError("Sign in with Microsoft before adding a shared mailbox.");

  const mailboxAddress = input.mailboxAddress.trim();
  await verifyMicrosoftMailbox(await getAccessToken(account), mailboxAddress);
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(mailboxConnections)
      .where(eq(mailboxConnections.id, account.id)).for("update");
    if (current?.status !== "active" || !current.encryptedRefreshToken) {
      throw new MailboxAccessError("Sign in with Microsoft before adding a shared mailbox.");
    }
    return insertConnection({
      ...input, mailboxAddress, provider: "microsoft", authMode: "delegated", sendMode: "draft",
      delegatedVia: current.mailboxAddress,
      encryptedRefreshToken: encryptSecret(decryptSecret(current.encryptedRefreshToken)),
    }, tx);
  });
}

export async function updateMailboxSendMode(id: string, sendMode: MailboxConnection["sendMode"]): Promise<boolean> {
  const rows = await db.update(mailboxConnections).set({ sendMode }).where(and(
    eq(mailboxConnections.id, id),
    sendMode === "draft" ? eq(mailboxConnections.provider, "microsoft") : undefined,
  )).returning({ id: mailboxConnections.id });
  return rows.length > 0;
}

export async function connectMailbox(input: {
  provider: "google";
  mailboxAddress: string;
  refreshToken: string;
  connectedByUserId: string;
}): Promise<void> {
  const { refreshToken, ...connection } = input;
  await insertConnection({
    ...connection,
    authMode: "delegated",
    encryptedRefreshToken: encryptSecret(refreshToken),
  });
}

export async function addApplicationMailbox(input: {
  provider: "microsoft";
  mailboxAddress: string;
  connectedByUserId: string;
}): Promise<MailboxConnection> {
  const mailboxAddress = input.mailboxAddress.trim();
  const accessToken = await getMicrosoftAccessToken(await getMicrosoftCredentials());
  await verifyMicrosoftMailbox(accessToken, mailboxAddress);
  return insertConnection({ ...input, mailboxAddress, authMode: "application" });
}

export async function disconnectMailbox(id: string): Promise<boolean> {
  const rows = await db.update(mailboxConnections)
    .set({ status: "disconnected" })
    .where(eq(mailboxConnections.id, id))
    .returning({ id: mailboxConnections.id });
  return rows.length > 0;
}

export async function recordPollResult(id: string, { error }: { error: unknown }): Promise<void> {
  await db.update(mailboxConnections)
    .set({
      lastPolledAt: new Date(),
      lastError: error == null ? null : error instanceof Error ? error.message : String(error),
      ...(isMailboxAccessError(error) ? { status: "error" } : {}),
    })
    .where(and(eq(mailboxConnections.id, id), eq(mailboxConnections.status, "active")));
}

export async function updateSyncCursor(id: string, cursor: string): Promise<void> {
  await db.update(mailboxConnections)
    .set({ syncCursor: cursor })
    .where(and(eq(mailboxConnections.id, id), eq(mailboxConnections.status, "active")));
}

export function getMailboxReadiness(connections: MailboxConnection[]) {
  const cutoff = Date.now() - 60 * 60 * 1000;
  const ready = connections.some((connection) =>
    connection.status === "active" && !connection.lastError &&
    connection.lastPolledAt && connection.lastPolledAt.getTime() >= cutoff
  );
  const current = connections.filter((connection) => connection.status !== "disconnected");
  return {
    ready,
    description: ready
      ? "Mailbox checked successfully within the last hour."
      : current.find((connection) => connection.lastError)?.lastError ??
        (current.some((connection) => connection.status === "active")
          ? "Connected, not checked yet"
          : "Connect an inbox that receives customer requests."),
  };
}
