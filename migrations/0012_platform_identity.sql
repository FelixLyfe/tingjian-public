CREATE TABLE platform_accounts (
 id text PRIMARY KEY, username text NOT NULL UNIQUE, name text NOT NULL,
 password_hash text NOT NULL, administrator boolean NOT NULL DEFAULT false,
 enabled boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE platform_spaces (id text PRIMARY KEY, name text NOT NULL, enabled boolean NOT NULL DEFAULT true);
--> statement-breakpoint
CREATE TABLE platform_memberships (
 account_id text NOT NULL REFERENCES platform_accounts(id), space text NOT NULL REFERENCES platform_spaces(id),
 role text NOT NULL CHECK (role IN ('product','technical')), PRIMARY KEY(account_id,space)
);
--> statement-breakpoint
CREATE TABLE platform_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor text NOT NULL, action text NOT NULL,
 target text NOT NULL, space text, reason text NOT NULL DEFAULT '', detail jsonb NOT NULL DEFAULT '{}',
 occurred_at bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE platform_initialization (id integer PRIMARY KEY CHECK(id=1));
