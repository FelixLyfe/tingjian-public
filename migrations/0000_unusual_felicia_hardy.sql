CREATE TABLE "feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space" text NOT NULL,
	"source" text DEFAULT 'default' NOT NULL,
	"record_id" text NOT NULL,
	"kind" text NOT NULL,
	"content" text NOT NULL,
	"category" text NOT NULL,
	"source_status" text,
	"occurred_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"status" text DEFAULT '待分诊' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"mode" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_source_identity" ON "feedback" USING btree ("space","source","kind","record_id");