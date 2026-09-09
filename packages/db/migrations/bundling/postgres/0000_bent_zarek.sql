CREATE TABLE IF NOT EXISTS "app_members" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "apps" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"platform" text NOT NULL,
	"bundle_id" text NOT NULL,
	"signing_public_key" text,
	"signing_private_key_encrypted" text,
	"auto_rollback_min_sample_size" integer,
	"auto_rollback_crash_rate_threshold" double precision,
	"auto_rollback_observation_window_ms" integer,
	"webhook_url" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_log" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"app_id" text,
	"actor_user_id" text,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "channels" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"name" text NOT NULL,
	"require_approval" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "deployment_events" (
	"id" text PRIMARY KEY NOT NULL,
	"release_id" text NOT NULL,
	"device_id" text NOT NULL,
	"event_type" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "devices" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"device_id" text NOT NULL,
	"platform" text NOT NULL,
	"app_version" text NOT NULL,
	"os_version" text,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"current_release_id" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "qa_test_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"release_id" text NOT NULL,
	"tester_device_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"feedback" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "releases" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"label" integer NOT NULL,
	"target_app_version" text DEFAULT '*' NOT NULL,
	"bundle_url" text NOT NULL,
	"bundle_hash" text NOT NULL,
	"bundle_size" integer NOT NULL,
	"diff_from_release_id" text,
	"diff_url" text,
	"diff_size" integer,
	"signature" text,
	"is_mandatory" boolean DEFAULT false NOT NULL,
	"rollout_percentage" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"description" text,
	"created_by_user_id" text,
	"approved_by_user_id" text,
	"approved_at" timestamp with time zone,
	"promoted_from_release_id" text,
	"ramp_from_percentage" integer,
	"ramp_to_percentage" integer,
	"ramp_duration_ms" integer,
	"ramp_started_at" timestamp with time zone,
	"commit_sha" text,
	"source_patch" text,
	"secret_scan_findings" jsonb,
	"scheduled_activation_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"promoted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rollout_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"release_id" text NOT NULL,
	"rule_type" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "app_members" ADD CONSTRAINT "app_members_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "channels" ADD CONSTRAINT "channels_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "deployment_events" ADD CONSTRAINT "deployment_events_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "devices" ADD CONSTRAINT "devices_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "qa_test_sessions" ADD CONSTRAINT "qa_test_sessions_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "releases" ADD CONSTRAINT "releases_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "rollout_rules" ADD CONSTRAINT "rollout_rules_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "app_members_app_user_unique_idx" ON "app_members" USING btree ("app_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "apps_org_slug_unique_idx" ON "apps" USING btree ("org_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "channels_app_name_unique_idx" ON "channels" USING btree ("app_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "devices_app_device_unique_idx" ON "devices" USING btree ("app_id","device_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "releases_channel_label_unique_idx" ON "releases" USING btree ("channel_id","label");