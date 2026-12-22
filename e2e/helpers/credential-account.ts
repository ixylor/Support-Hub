import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { account, user } from "@/lib/auth/schema";
import { db } from "@/lib/db/client";

export async function seedCredentialAccount({
  email,
  name,
  password,
  role = "agent",
}: {
  email: string;
  name: string;
  password: string;
  role?: typeof user.$inferInsert.role;
}) {
  const hash = await hashPassword(password);

  return db.transaction(async (tx) => {
    // The email upsert locks this user's row until the credential write commits.
    const [seededUser] = await tx.insert(user)
      .values({ id: randomUUID(), email: email.toLowerCase(), name, role })
      .onConflictDoUpdate({ target: user.email, set: { name, role } })
      .returning({ id: user.id });

    const credential = {
      userId: seededUser.id,
      accountId: seededUser.id,
      providerId: "credential",
      password: hash,
    };
    const updated = await tx.update(account)
      .set({ password: hash })
      .where(and(
        eq(account.userId, credential.userId),
        eq(account.accountId, credential.accountId),
        eq(account.providerId, credential.providerId),
      ))
      .returning({ id: account.id });

    if (!updated.length) {
      await tx.insert(account).values({ id: randomUUID(), ...credential });
    }

    return seededUser;
  });
}
