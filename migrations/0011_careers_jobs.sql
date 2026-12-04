CREATE TABLE `career_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`summary` text,
	`location` text,
	`employment_type` text NOT NULL,
	`workplace_type` text NOT NULL,
	`description` text NOT NULL,
	`status` text NOT NULL,
	`published_at` text,
	`closed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "career_jobs_instants_check" CHECK((published_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', published_at, '+0 days') IS published_at) AND (closed_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', closed_at, '+0 days') IS closed_at) AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at),
	CONSTRAINT "career_jobs_slug_check" CHECK(slug GLOB '[a-z0-9]*' AND slug NOT GLOB '*[^a-z0-9-]*' AND slug NOT GLOB '*--*' AND substr(slug, -1) <> '-'),
	CONSTRAINT "career_jobs_fields_check" CHECK(length(trim(title)) BETWEEN 1 AND 150 AND (summary IS NULL OR length(trim(summary)) <= 500) AND (location IS NULL OR length(trim(location)) <= 200) AND length(trim(description)) BETWEEN 1 AND 30000),
	CONSTRAINT "career_jobs_type_check" CHECK(employment_type IN ('full_time', 'part_time', 'contract', 'temporary', 'internship') AND workplace_type IN ('on_site', 'hybrid', 'remote')),
	CONSTRAINT "career_jobs_lifecycle_check" CHECK((status = 'draft' AND published_at IS NULL AND closed_at IS NULL) OR (status = 'published' AND published_at IS NOT NULL AND closed_at IS NULL) OR (status = 'closed' AND published_at IS NOT NULL AND closed_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `career_jobs_publication_idx` ON `career_jobs` (`organization_id`,`status`,`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `career_jobs_organization_id_id_unique` ON `career_jobs` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `career_jobs_organization_slug_unique` ON `career_jobs` (`organization_id`,`slug`);