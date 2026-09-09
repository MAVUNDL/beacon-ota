ALTER TABLE "apps" ADD COLUMN "auto_rollback_min_sample_size" integer;--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "auto_rollback_crash_rate_threshold" double precision;--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "auto_rollback_observation_window_ms" integer;--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "webhook_url" text;--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "ramp_from_percentage" integer;--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "ramp_to_percentage" integer;--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "ramp_duration_ms" integer;--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "ramp_started_at" timestamp with time zone;