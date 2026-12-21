import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import * as authSchema from "@/lib/auth/schema";

const queryClient = postgres(process.env.DATABASE_URL!);

const databaseSchema = { ...schema, ...authSchema };
export const db = drizzle(queryClient, { schema: databaseSchema });

// Advisory locks span external calls. Keep their connections separate from the
// short writes and checkpoint work those operations need while holding a lock.
export const lockDb = drizzle(postgres(process.env.DATABASE_URL!, { max: 4, idle_timeout: 10 }), {
  schema: databaseSchema,
});
