CREATE TABLE `site_authors` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`name` text NOT NULL,
	`image` text,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `site_authors_organization_idx` ON `site_authors` (`organization_id`,`name`);--> statement-breakpoint
ALTER TABLE `content_documents` ADD `site_author_id` text REFERENCES site_authors(id) ON DELETE SET NULL;
--> statement-breakpoint
INSERT INTO site_authors (id, organization_id, name, image)
SELECT DISTINCT 'legacy:' || length(p.organization_id) || ':' || p.organization_id || u.id,
       p.organization_id, u.name, u.image
FROM content_documents p
JOIN user u ON u.id = p.author_id
WHERE p.kind = 'article' AND p.row_role = 'root' AND trim(u.name) <> '';
--> statement-breakpoint
UPDATE content_documents AS p
SET site_author_id = (SELECT a.id FROM site_authors a
                      WHERE a.id = 'legacy:' || length(p.organization_id) || ':' || p.organization_id || p.author_id),
    created_by = COALESCE(p.created_by, p.author_id)
WHERE p.kind = 'article' AND p.row_role = 'root' AND p.author_id IS NOT NULL;
