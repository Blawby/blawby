-- Stored values still on the KrabiClaw names move to their Blawby form, so the
-- readers of the old values can be deleted. Every statement matches an exact
-- prefix, suffix, key or id; customer-authored prose is not rewritten. Row
-- counts are production (blawby-production-v31) on 2026-11-29; staging holds
-- the same rows.
--
-- Sites whose public pages carry a rewritten URL get a pending cache
-- invalidation, as an editor write would, so the next business sweep purges
-- their cached pages. Taken before the rewrites, which remove what it matches.
-- Production: 8 organizations.
INSERT INTO public_resource_cache_invalidations (id, organization_id, reason, status, created_at)
SELECT lower(hex(randomblob(16))), organization_id, 'media_host_migration', 'pending', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (
  SELECT organization_id FROM media_assets WHERE substr(public_url, 1, 28) = 'https://media.krabiclaw.com/'
  UNION SELECT d.organization_id FROM content_blocks b JOIN content_documents d ON d.id = b.document_id
    WHERE instr(b.data_json, 'https://media.krabiclaw.com/') > 0
  UNION SELECT id FROM organization WHERE instr(settings_json, 'https://media.krabiclaw.com/') > 0
  UNION SELECT organization_id FROM content_documents
    WHERE instr(json_extract(metadata_json, '$.call_to_action.url'), 'krabiclaw.com/') > 0
);--> statement-breakpoint
-- media.blawby.com serves the same R2 objects (same size and ETag, sampled
-- 2026-11-29). Every row's URL is the old host followed by its r2_key.
-- Production: 1,232 rows.
UPDATE media_assets
SET public_url = 'https://media.blawby.com/' || substr(public_url, 29)
WHERE substr(public_url, 1, 28) = 'https://media.krabiclaw.com/';--> statement-breakpoint
-- Links to North Carolina Legal Services' own media in its page markdown.
-- Production: 21 rows, all under its own media prefix.
UPDATE content_blocks
SET data_json = replace(data_json,
  'https://media.krabiclaw.com/organizations/org-ncls-blawby/',
  'https://media.blawby.com/organizations/org-ncls-blawby/')
WHERE instr(data_json, 'https://media.krabiclaw.com/organizations/org-ncls-blawby/') > 0;--> statement-breakpoint
-- The same links in its site settings. Production: 1 row.
UPDATE organization
SET settings_json = replace(settings_json,
  'https://media.krabiclaw.com/organizations/org-ncls-blawby/',
  'https://media.blawby.com/organizations/org-ncls-blawby/')
WHERE id = 'org-ncls-blawby'
  AND instr(settings_json, 'https://media.krabiclaw.com/organizations/org-ncls-blawby/') > 0;--> statement-breakpoint
-- Its two PDF redirects from the previous site. Production: 2 rows.
UPDATE organization_redirects
SET to_path = 'https://media.blawby.com/' || substr(to_path, 29)
WHERE substr(to_path, 1, 28) = 'https://media.krabiclaw.com/';--> statement-breakpoint
-- Demo posts' calls to action. Production: 5 rows.
UPDATE content_documents
SET metadata_json = json_set(metadata_json, '$.call_to_action.url',
  'https://demo.blawby.com/' || substr(json_extract(metadata_json, '$.call_to_action.url'), 28))
WHERE organization_id = 'org-demo'
  AND substr(json_extract(metadata_json, '$.call_to_action.url'), 1, 27) = 'https://demo.krabiclaw.com/';--> statement-breakpoint
-- Blawby's two launch posts link the article under its current address.
-- Production: 2 rows.
UPDATE content_documents
SET metadata_json = json_set(metadata_json, '$.call_to_action.url',
  'https://blawby.com/blog/airbnb-vrbo-and-direct-bookings-grow-your-rental-business-with-blawby?'
    || substr(json_extract(metadata_json, '$.call_to_action.url'), 101))
WHERE organization_id = 'platform'
  AND substr(json_extract(metadata_json, '$.call_to_action.url'), 1, 100)
    = 'https://krabiclaw.com/blog/airbnb-vrbo-and-direct-bookings-grow-your-rental-business-with-krabiclaw?';--> statement-breakpoint
-- Organizations created by onboarding carry the draft that created them under
-- the current marker key. Production: 4 rows (one draft still active).
UPDATE organization
SET metadata = json_set(
  json_remove(metadata, '$.__krabiclaw_organization_creation_marker'),
  '$.__blawby_organization_creation_marker',
  json_extract(metadata, '$.__krabiclaw_organization_creation_marker'))
WHERE json_valid(metadata)
  AND json_extract(metadata, '$.__krabiclaw_organization_creation_marker') IS NOT NULL
  AND json_extract(metadata, '$.__blawby_organization_creation_marker') IS NULL;--> statement-breakpoint
-- A retired subdomain renamed on krabiclaw.com redirects straight to where its
-- successor now lives instead of through a second retired host.
-- Production: 2 rows (kanpai-japanese-omakase-sushi-bar-vinyl, cedar-legal-demo).
UPDATE organization_domains
SET successor_domain = (
  SELECT next.successor_domain FROM organization_domains next
  WHERE next.domain = organization_domains.successor_domain AND next.status = 'retired')
WHERE status = 'retired'
  AND successor_domain LIKE '%.krabiclaw.com'
  AND EXISTS (
    SELECT 1 FROM organization_domains next
    WHERE next.domain = organization_domains.successor_domain AND next.status = 'retired'
      AND next.successor_domain LIKE '%.blawby.com');--> statement-breakpoint
-- The two custom domains still recorded on customers.krabiclaw.com. The
-- krabiclaw.com zone holds no custom hostnames; the app's zone holds every one.
-- Each row takes what Cloudflare and DNS answered on 2026-11-29, mapped the way
-- syncDomainWithCloudflare maps it.
-- kikuzuki-thailand.com: Cloudflare hostname a8b2ce60 is "moved" (the apex
-- does not resolve to the SaaS zone). Production: 1 row.
UPDATE organization_domains
SET dns_target = 'customers.blawby.com',
    cloudflare_hostname_id = 'a8b2ce60-eb96-49f4-9db0-863db89c504f',
    cloudflare_hostname_status = 'moved',
    cloudflare_ssl_status = 'active',
    dns_status = 'pending',
    status = 'failed',
    error_message = 'custom hostname does not CNAME to this zone.; The hostname is using Cloudflare and cannot be activated with an TXT or HTTP validation token. To activate the custom hostname, the DNS target needs to point to the SaaS zone',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'domain-kikuzuki-thailand-apex' AND dns_target = 'customers.krabiclaw.com';--> statement-breakpoint
-- northcarolinalegalservices.org: Cloudflare holds no hostname for it and its
-- apex resolves to another host. A check from the dashboard creates the
-- hostname again. Production: 1 row.
UPDATE organization_domains
SET dns_target = 'customers.blawby.com',
    cloudflare_hostname_id = NULL,
    cloudflare_hostname_status = NULL,
    cloudflare_ssl_status = NULL,
    dns_status = 'invalid',
    dns_resolved_target = NULL,
    status = 'pending',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = '82ef47f8-b234-4a5d-81dd-55d1f6da14eb' AND dns_target = 'customers.krabiclaw.com';--> statement-breakpoint
-- Usage the platform recorded under its old name. Production: 90 rows.
UPDATE usage_events SET provider = 'blawby' WHERE provider = 'krabiclaw';--> statement-breakpoint
-- Anonymous guests' generated addresses, now generated on customers.blawby.local.
-- Production: 146 rows.
UPDATE `user`
SET email = substr(email, 1, length(email) - 26) || '@customers.blawby.local'
WHERE substr(email, -26) = '@customers.krabiclaw.local';
