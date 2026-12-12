CREATE TABLE "feedback_governance" (
	"feedback_id" uuid PRIMARY KEY NOT NULL,
	"space" text NOT NULL,
	"value" jsonb NOT NULL
);
