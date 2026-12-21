import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { appSecrets } from "@/lib/db/schema";
import { decryptSecret, encryptSecret } from "./crypto";

export class SecretDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretDecryptionError";
  }
}

export async function getSecret(key: string): Promise<string | null> {
  const [row] = await db
    .select({ encryptedValue: appSecrets.encryptedValue })
    .from(appSecrets)
    .where(eq(appSecrets.key, key))
    .limit(1);

  if (!row) {
    return null;
  }

  return decryptStoredSecret(key, row.encryptedValue);
}

function decryptStoredSecret(key: string, encryptedValue: string): string {
  try {
    return decryptSecret(encryptedValue);
  } catch (error) {
    throw new SecretDecryptionError(
      `Failed to decrypt secret "${key}": ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export async function getSecrets(keys: string[]): Promise<Map<string, string>> {
  const rows = await db
    .select({ key: appSecrets.key, encryptedValue: appSecrets.encryptedValue })
    .from(appSecrets)
    .where(inArray(appSecrets.key, keys));
  return new Map(rows.map(({ key, encryptedValue }) => [key, decryptStoredSecret(key, encryptedValue)]));
}

export async function setSecret(
  key: string,
  value: string,
  updatedByUserId: string
): Promise<void> {
  await setSecrets({ [key]: value }, updatedByUserId);
}

export async function setSecrets(values: Record<string, string>, updatedByUserId: string): Promise<void> {
  await db
    .insert(appSecrets)
    .values(Object.entries(values).map(([key, value]) => ({ key, encryptedValue: encryptSecret(value), updatedByUserId })))
    .onConflictDoUpdate({
      target: appSecrets.key,
      set: { encryptedValue: sql`excluded.encrypted_value`, updatedByUserId, updatedAt: new Date() },
    });
}
