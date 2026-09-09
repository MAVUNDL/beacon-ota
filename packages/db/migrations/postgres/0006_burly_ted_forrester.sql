ALTER TYPE "public"."release_status" ADD VALUE 'scheduled';--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "scheduled_activation_at" timestamp with time zone;