CREATE TABLE installation_source (
  id integer PRIMARY KEY CONSTRAINT installation_source_singleton CHECK (id = 1),
  source text NOT NULL
);
--> statement-breakpoint
DO $migration$
DECLARE previous_default text;
BEGIN
  SELECT column_default INTO STRICT previous_default
    FROM information_schema.columns
   WHERE table_schema = current_schema() AND table_name = 'feedback' AND column_name = 'source';
  EXECUTE format('INSERT INTO installation_source(id, source) VALUES (1, %s)', previous_default);
END
$migration$;
