CREATE TABLE "probe_control" (
	"space" text PRIMARY KEY NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"active_run" uuid,
	"lease_until" bigint
);
