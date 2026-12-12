CREATE TABLE "source_state" (
	"space" text PRIMARY KEY NOT NULL,
	"stopped" boolean DEFAULT false NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"active_run" uuid,
	"lease_until" bigint,
	"last_attempt_at" bigint,
	"last_success_at" bigint,
	"result" jsonb
);
