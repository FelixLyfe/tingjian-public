CREATE TABLE "feedback_traces" (
	"feedback_id" uuid PRIMARY KEY NOT NULL,
	"space" text NOT NULL,
	"report" jsonb NOT NULL
);
