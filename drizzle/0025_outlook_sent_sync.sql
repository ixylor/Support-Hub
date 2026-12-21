CREATE TYPE "public"."message_sent_via" AS ENUM('support_hub', 'outlook');--> statement-breakpoint
ALTER TYPE "public"."message_delivery" ADD VALUE 'discarded';--> statement-breakpoint
ALTER TABLE "mailbox_connections" ADD COLUMN "sent_sync_cursor" text;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN "sent_via" "message_sent_via";--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN "draft_body" text;--> statement-breakpoint
UPDATE "mailbox_connections"
SET "sent_sync_cursor" = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
WHERE "provider" = 'microsoft';
