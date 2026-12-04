PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_organization_redirects` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`locale` text NOT NULL,
	`from_path` text NOT NULL,
	`to_path` text,
	`status_code` integer DEFAULT 301 NOT NULL,
	`behavior` text DEFAULT 'redirect' NOT NULL,
	`reason` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "organization_redirects_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "organization_redirects_from_path_check" CHECK(from_path LIKE '/%'),
	CONSTRAINT "organization_redirects_redirect_to_path_check" CHECK(behavior != 'redirect' OR to_path IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_organization_redirects`("id", "organization_id", "locale", "from_path", "to_path", "status_code", "behavior", "reason", "source", "created_at", "updated_at") SELECT "id", "organization_id", "locale", "from_path", "to_path", "status_code", "behavior", "reason", "source", "created_at", "updated_at" FROM `organization_redirects`;--> statement-breakpoint
DROP TABLE `organization_redirects`;--> statement-breakpoint
ALTER TABLE `__new_organization_redirects` RENAME TO `organization_redirects`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `organization_redirects_organization_id_idx` ON `organization_redirects` (`organization_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_redirects_org_locale_from_path_unique` ON `organization_redirects` (`organization_id`,`locale`,`from_path`);--> statement-breakpoint
ALTER TABLE `organization` DROP COLUMN `canonical_url`;