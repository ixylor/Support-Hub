DO $$ BEGIN
  CREATE TYPE "public"."mailbox_send_mode" AS ENUM('send', 'draft');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."message_delivery" AS ENUM('sent', 'drafted');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TYPE "public"."send_attempt_status" ADD VALUE IF NOT EXISTS 'drafted';--> statement-breakpoint
ALTER TABLE "mailbox_connections" ADD COLUMN IF NOT EXISTS "send_mode" "mailbox_send_mode" DEFAULT 'send' NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_connections" ADD COLUMN IF NOT EXISTS "delegated_via" text;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN IF NOT EXISTS "delivery" "message_delivery";--> statement-breakpoint
ALTER TABLE "ticket_send_attempts" ADD COLUMN IF NOT EXISTS "delivery" "message_delivery";--> statement-breakpoint
UPDATE "ticket_messages" SET "delivery" = 'sent' WHERE "direction" = 'outbound' AND "delivery" IS NULL;--> statement-breakpoint
UPDATE "ticket_send_attempts" SET "delivery" = 'sent' WHERE "status" = 'sent' AND "delivery" IS NULL;
