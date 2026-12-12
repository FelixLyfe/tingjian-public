ALTER TABLE "deleted_feedback" ADD COLUMN "policy_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "deleted_feedback" ADD COLUMN "expires_at" bigint;--> statement-breakpoint
ALTER TABLE "source_state" ADD COLUMN "control_key" uuid DEFAULT gen_random_uuid() NOT NULL;