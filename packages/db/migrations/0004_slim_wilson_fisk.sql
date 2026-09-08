ALTER TYPE "public"."release_status" ADD VALUE 'pending_approval';--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "require_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "approved_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "releases" ADD CONSTRAINT "releases_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
