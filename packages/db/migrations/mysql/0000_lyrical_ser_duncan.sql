CREATE TABLE `api_keys` (
	`id` varchar(36) NOT NULL,
	`org_id` varchar(36) NOT NULL,
	`name` text NOT NULL,
	`key_prefix` text NOT NULL,
	`key_hash` text NOT NULL,
	`created_at` datetime(3) NOT NULL,
	`last_used_at` datetime(3),
	`revoked_at` datetime(3),
	CONSTRAINT `api_keys_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `app_members` (
	`id` varchar(36) NOT NULL,
	`app_id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`role` text NOT NULL DEFAULT ('member'),
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `app_members_id` PRIMARY KEY(`id`),
	CONSTRAINT `app_members_app_user_unique_idx` UNIQUE(`app_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `apps` (
	`id` varchar(36) NOT NULL,
	`org_id` varchar(36) NOT NULL,
	`name` text NOT NULL,
	`slug` varchar(255) NOT NULL,
	`platform` text NOT NULL,
	`bundle_id` text NOT NULL,
	`signing_public_key` text,
	`signing_private_key_encrypted` text,
	`auto_rollback_min_sample_size` int,
	`auto_rollback_crash_rate_threshold` double,
	`auto_rollback_observation_window_ms` int,
	`webhook_url` text,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `apps_id` PRIMARY KEY(`id`),
	CONSTRAINT `apps_org_slug_unique_idx` UNIQUE(`org_id`,`slug`)
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` varchar(36) NOT NULL,
	`org_id` varchar(36) NOT NULL,
	`app_id` varchar(36),
	`actor_user_id` varchar(36),
	`action` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` varchar(36),
	`metadata` json NOT NULL DEFAULT ('{}'),
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `audit_log_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `channels` (
	`id` varchar(36) NOT NULL,
	`app_id` varchar(36) NOT NULL,
	`name` varchar(255) NOT NULL,
	`require_approval` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `channels_id` PRIMARY KEY(`id`),
	CONSTRAINT `channels_app_name_unique_idx` UNIQUE(`app_id`,`name`)
);
--> statement-breakpoint
CREATE TABLE `deployment_events` (
	`id` varchar(36) NOT NULL,
	`release_id` varchar(36) NOT NULL,
	`device_id` text NOT NULL,
	`event_type` text NOT NULL,
	`metadata` json NOT NULL DEFAULT ('{}'),
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `deployment_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `devices` (
	`id` varchar(36) NOT NULL,
	`app_id` varchar(36) NOT NULL,
	`device_id` varchar(255) NOT NULL,
	`platform` text NOT NULL,
	`app_version` text NOT NULL,
	`os_version` text,
	`first_seen_at` datetime(3) NOT NULL,
	`last_seen_at` datetime(3) NOT NULL,
	`current_release_id` varchar(36),
	CONSTRAINT `devices_id` PRIMARY KEY(`id`),
	CONSTRAINT `devices_app_device_unique_idx` UNIQUE(`app_id`,`device_id`)
);
--> statement-breakpoint
CREATE TABLE `organizations` (
	`id` varchar(36) NOT NULL,
	`name` text NOT NULL,
	`slug` varchar(255) NOT NULL,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `organizations_id` PRIMARY KEY(`id`),
	CONSTRAINT `organizations_slug_unique` UNIQUE(`slug`)
);
--> statement-breakpoint
CREATE TABLE `qa_test_sessions` (
	`id` varchar(36) NOT NULL,
	`release_id` varchar(36) NOT NULL,
	`tester_device_id` text NOT NULL,
	`status` text NOT NULL DEFAULT ('pending'),
	`feedback` text,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `qa_test_sessions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `releases` (
	`id` varchar(36) NOT NULL,
	`channel_id` varchar(36) NOT NULL,
	`label` int NOT NULL,
	`target_app_version` text NOT NULL DEFAULT ('*'),
	`bundle_url` text NOT NULL,
	`bundle_hash` text NOT NULL,
	`bundle_size` int NOT NULL,
	`diff_from_release_id` varchar(36),
	`diff_url` text,
	`diff_size` int,
	`signature` text,
	`is_mandatory` boolean NOT NULL DEFAULT false,
	`rollout_percentage` int NOT NULL DEFAULT 0,
	`status` text NOT NULL DEFAULT ('active'),
	`description` text,
	`created_by_user_id` varchar(36),
	`approved_by_user_id` varchar(36),
	`approved_at` datetime(3),
	`promoted_from_release_id` varchar(36),
	`ramp_from_percentage` int,
	`ramp_to_percentage` int,
	`ramp_duration_ms` int,
	`ramp_started_at` datetime(3),
	`commit_sha` text,
	`source_patch` text,
	`secret_scan_findings` json,
	`scheduled_activation_at` datetime(3),
	`created_at` datetime(3) NOT NULL,
	`promoted_at` datetime(3),
	CONSTRAINT `releases_id` PRIMARY KEY(`id`),
	CONSTRAINT `releases_channel_label_unique_idx` UNIQUE(`channel_id`,`label`)
);
--> statement-breakpoint
CREATE TABLE `rollout_rules` (
	`id` varchar(36) NOT NULL,
	`release_id` varchar(36) NOT NULL,
	`rule_type` text NOT NULL,
	`config` json NOT NULL DEFAULT ('{}'),
	CONSTRAINT `rollout_rules_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` varchar(36) NOT NULL,
	`org_id` varchar(36) NOT NULL,
	`email` varchar(255) NOT NULL,
	`name` text NOT NULL,
	`password_hash` text NOT NULL,
	`role` text NOT NULL DEFAULT ('member'),
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_email_unique_idx` UNIQUE(`email`)
);
--> statement-breakpoint
ALTER TABLE `api_keys` ADD CONSTRAINT `api_keys_org_id_organizations_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `app_members` ADD CONSTRAINT `app_members_app_id_apps_id_fk` FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `app_members` ADD CONSTRAINT `app_members_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `apps` ADD CONSTRAINT `apps_org_id_organizations_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_log` ADD CONSTRAINT `audit_log_org_id_organizations_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_log` ADD CONSTRAINT `audit_log_app_id_apps_id_fk` FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_log` ADD CONSTRAINT `audit_log_actor_user_id_users_id_fk` FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `channels` ADD CONSTRAINT `channels_app_id_apps_id_fk` FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `deployment_events` ADD CONSTRAINT `deployment_events_release_id_releases_id_fk` FOREIGN KEY (`release_id`) REFERENCES `releases`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `devices` ADD CONSTRAINT `devices_app_id_apps_id_fk` FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `qa_test_sessions` ADD CONSTRAINT `qa_test_sessions_release_id_releases_id_fk` FOREIGN KEY (`release_id`) REFERENCES `releases`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `releases` ADD CONSTRAINT `releases_channel_id_channels_id_fk` FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `releases` ADD CONSTRAINT `releases_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `releases` ADD CONSTRAINT `releases_approved_by_user_id_users_id_fk` FOREIGN KEY (`approved_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `rollout_rules` ADD CONSTRAINT `rollout_rules_release_id_releases_id_fk` FOREIGN KEY (`release_id`) REFERENCES `releases`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_org_id_organizations_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON DELETE cascade ON UPDATE no action;