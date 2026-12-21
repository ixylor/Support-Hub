DO $$ BEGIN
  CREATE TYPE "public"."mailbox_auth_mode" AS ENUM('delegated', 'application');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "mailbox_connections" ADD COLUMN IF NOT EXISTS "auth_mode" "mailbox_auth_mode" DEFAULT 'delegated' NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_connections" ALTER COLUMN "encrypted_refresh_token" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_connections" ADD COLUMN IF NOT EXISTS "last_polled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mailbox_connections" ADD COLUMN IF NOT EXISTS "last_error" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "mailbox_connections" ADD CONSTRAINT "mailbox_connections_delegated_token"
    CHECK ("auth_mode" <> 'delegated' OR "encrypted_refresh_token" IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
UPDATE "mailbox_connections"
SET "status" = 'disconnected', "updated_at" = now()
WHERE "provider" = 'microsoft' AND "auth_mode" = 'delegated' AND "status" = 'active';--> statement-breakpoint
DROP INDEX IF EXISTS "mailbox_connections_one_active";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mailbox_connections_active_address"
ON "mailbox_connections" USING btree ("provider", lower("mailbox_address"))
WHERE "status" = 'active';
