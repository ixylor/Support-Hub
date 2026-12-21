CREATE TYPE "public"."workflow_run_status" AS ENUM('queued', 'running', 'waiting_review', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."workflow_run_trigger" AS ENUM('new_ticket', 'customer_reply', 'manual', 'retry');--> statement-breakpoint
CREATE TABLE "workflow_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"inbound_message_id" uuid NOT NULL,
	"trigger" "workflow_run_trigger" NOT NULL,
	"status" "workflow_run_status" DEFAULT 'queued' NOT NULL,
	"job_id" uuid,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ticket_send_attempts" ALTER COLUMN "approval_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_send_attempts" ADD COLUMN "idempotency_key" uuid;--> statement-breakpoint
ALTER TABLE "ticket_send_attempts" ADD COLUMN "message_id" uuid;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_inbound_message_id_ticket_messages_id_fk" FOREIGN KEY ("inbound_message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_ticket_inbound_idx" ON "workflow_runs" USING btree ("ticket_id","inbound_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_one_active_per_ticket_idx" ON "workflow_runs" USING btree ("ticket_id") WHERE "workflow_runs"."status" in ('queued', 'running', 'waiting_review');--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_send_attempts_ticket_idempotency_idx" ON "ticket_send_attempts" USING btree ("ticket_id","idempotency_key");--> statement-breakpoint
ALTER TABLE "ticket_send_attempts" ADD CONSTRAINT "ticket_send_attempts_one_source" CHECK (num_nonnulls("ticket_send_attempts"."approval_id", "ticket_send_attempts"."idempotency_key") = 1);
--> statement-breakpoint
INSERT INTO "workflow_runs" ("ticket_id", "inbound_message_id", "trigger", "status", "finished_at")
SELECT DISTINCT ON ("ticket_id") "ticket_id", "id", 'new_ticket', 'completed', now()
FROM "ticket_messages"
WHERE "direction" = 'inbound'
ORDER BY "ticket_id", "sent_at" DESC, "id" DESC
ON CONFLICT ("ticket_id", "inbound_message_id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "ticket_send_attempts" (
  "ticket_id", "idempotency_key", "status", "message_id", "delivery", "completed_at"
)
SELECT "ticket_id", substring("key" from 6)::uuid,
  CASE "result"->>'delivery' WHEN 'sent' THEN 'sent' WHEN 'drafted' THEN 'drafted' ELSE 'sending' END::send_attempt_status,
  ("result"->>'messageId')::uuid,
  ("result"->>'delivery')::message_delivery,
  CASE WHEN "result"->>'messageId' IS NOT NULL THEN now() END
FROM "ticket_reply_requests"
WHERE "key" ~* '^send:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
ON CONFLICT ("ticket_id", "idempotency_key") DO NOTHING;
