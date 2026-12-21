CREATE TYPE "public"."ticket_source" AS ENUM('email', 'web');--> statement-breakpoint
CREATE TABLE "support_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"web_form_mailbox_connection_id" uuid,
	CONSTRAINT "support_settings_singleton" CHECK ("support_settings"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "web_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ip_hash" text NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN "sender_name" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "source" "ticket_source" DEFAULT 'email' NOT NULL;--> statement-breakpoint
ALTER TABLE "support_settings" ADD CONSTRAINT "support_settings_web_form_mailbox_connection_id_mailbox_connections_id_fk" FOREIGN KEY ("web_form_mailbox_connection_id") REFERENCES "public"."mailbox_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "web_submissions_ip_hash_created_at_idx" ON "web_submissions" USING btree ("ip_hash","created_at");--> statement-breakpoint
CREATE INDEX "web_submissions_email_created_at_idx" ON "web_submissions" USING btree ("email","created_at");