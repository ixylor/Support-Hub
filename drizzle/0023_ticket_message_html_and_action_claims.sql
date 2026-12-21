CREATE TABLE IF NOT EXISTS "ticket_reply_requests" (
	"ticket_id" uuid NOT NULL,
	"key" text NOT NULL,
	"result" jsonb,
	CONSTRAINT "ticket_reply_requests_ticket_id_tickets_id_fk"
		FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN IF NOT EXISTS "body_html" text;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN IF NOT EXISTS "workflow_requested" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ticket_reply_requests_ticket_key_idx" ON "ticket_reply_requests" ("ticket_id", "key");
