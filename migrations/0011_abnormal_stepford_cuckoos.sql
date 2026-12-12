CREATE TABLE "analyses" (
	"feedback_id" uuid PRIMARY KEY NOT NULL,
	"space" text NOT NULL,
	"value" jsonb NOT NULL
);
