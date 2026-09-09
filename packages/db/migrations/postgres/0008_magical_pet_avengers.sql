-- Hand-adjusted after `drizzle-kit generate`: going multi-dialect meant switching every id/foreign
-- key column from Postgres's native `uuid` type to a plain `text` (application-generated UUIDs,
-- so MySQL/SQLite share the same primary-key strategy — see schema/postgres.ts's doc comment) and
-- every native enum column to `text` (see enums.ts's doc comment). The auto-generated version of
-- this migration tried to `ALTER COLUMN ... SET DATA TYPE text` on both sides of a foreign key one
-- table at a time, which Postgres rejects mid-migration — a FK requires both sides to be the same
-- type at all times, and it validates that immediately per statement, not at the end of the
-- transaction. Every foreign key is dropped first, then every column conversion runs (unchanged
-- from what drizzle-kit generated), then every foreign key is re-added with the exact same
-- ON DELETE behavior schema/postgres.ts already declares.
ALTER TABLE "api_keys" DROP CONSTRAINT "api_keys_org_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "app_members" DROP CONSTRAINT "app_members_app_id_apps_id_fk";--> statement-breakpoint
ALTER TABLE "app_members" DROP CONSTRAINT "app_members_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "apps" DROP CONSTRAINT "apps_org_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_org_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_app_id_apps_id_fk";--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_actor_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "channels" DROP CONSTRAINT "channels_app_id_apps_id_fk";--> statement-breakpoint
ALTER TABLE "deployment_events" DROP CONSTRAINT "deployment_events_release_id_releases_id_fk";--> statement-breakpoint
ALTER TABLE "devices" DROP CONSTRAINT "devices_app_id_apps_id_fk";--> statement-breakpoint
ALTER TABLE "qa_test_sessions" DROP CONSTRAINT "qa_test_sessions_release_id_releases_id_fk";--> statement-breakpoint
ALTER TABLE "releases" DROP CONSTRAINT "releases_channel_id_channels_id_fk";--> statement-breakpoint
ALTER TABLE "releases" DROP CONSTRAINT "releases_created_by_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "releases" DROP CONSTRAINT "releases_approved_by_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "rollout_rules" DROP CONSTRAINT "rollout_rules_release_id_releases_id_fk";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_org_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "api_keys" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "api_keys" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "api_keys" ALTER COLUMN "org_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "api_keys" ALTER COLUMN "created_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "app_members" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "app_members" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "app_members" ALTER COLUMN "app_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "app_members" ALTER COLUMN "user_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "app_members" ALTER COLUMN "role" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "app_members" ALTER COLUMN "role" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "app_members" ALTER COLUMN "role" SET DEFAULT 'member';--> statement-breakpoint
ALTER TABLE "app_members" ALTER COLUMN "created_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "apps" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "apps" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "apps" ALTER COLUMN "org_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "apps" ALTER COLUMN "platform" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "apps" ALTER COLUMN "created_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "org_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "app_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "actor_user_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "target_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "created_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "channels" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "channels" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "channels" ALTER COLUMN "app_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "channels" ALTER COLUMN "created_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "deployment_events" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "deployment_events" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "deployment_events" ALTER COLUMN "release_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "deployment_events" ALTER COLUMN "event_type" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "deployment_events" ALTER COLUMN "created_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "app_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "platform" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "first_seen_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "last_seen_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "current_release_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "organizations" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "organizations" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "organizations" ALTER COLUMN "created_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "qa_test_sessions" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "qa_test_sessions" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "qa_test_sessions" ALTER COLUMN "release_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "qa_test_sessions" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "qa_test_sessions" ALTER COLUMN "status" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "qa_test_sessions" ALTER COLUMN "status" SET DEFAULT 'pending';--> statement-breakpoint
ALTER TABLE "qa_test_sessions" ALTER COLUMN "created_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "channel_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "diff_from_release_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "status" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "status" SET DEFAULT 'active';--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "created_by_user_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "approved_by_user_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "promoted_from_release_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "releases" ALTER COLUMN "created_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "rollout_rules" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "rollout_rules" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "rollout_rules" ALTER COLUMN "release_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "rollout_rules" ALTER COLUMN "rule_type" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "org_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'member';--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "created_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_members" ADD CONSTRAINT "app_members_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_members" ADD CONSTRAINT "app_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_events" ADD CONSTRAINT "deployment_events_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_test_sessions" ADD CONSTRAINT "qa_test_sessions_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases" ADD CONSTRAINT "releases_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases" ADD CONSTRAINT "releases_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases" ADD CONSTRAINT "releases_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rollout_rules" ADD CONSTRAINT "rollout_rules_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
DROP TYPE "public"."deployment_event_type";--> statement-breakpoint
DROP TYPE "public"."platform";--> statement-breakpoint
DROP TYPE "public"."qa_session_status";--> statement-breakpoint
DROP TYPE "public"."release_status";--> statement-breakpoint
DROP TYPE "public"."rollout_rule_type";--> statement-breakpoint
DROP TYPE "public"."user_role";
