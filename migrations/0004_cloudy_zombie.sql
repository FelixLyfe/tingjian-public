CREATE TABLE "deleted_feedback" (
	"space" text NOT NULL,
	"identity_hash" text NOT NULL,
	"deleted_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "deleted_feedback_identity" ON "deleted_feedback" USING btree ("space","identity_hash");