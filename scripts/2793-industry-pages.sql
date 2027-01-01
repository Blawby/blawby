-- Owner-run content step for #2793, after the Wide image layout ships.
-- Run the statements as one D1 batch. Before applying, read the candidates
-- with the SELECT inside the opening CTE. Expect all five English pages with
-- the published Image with text, Highlights heading, and list in positions 0–2.
-- Any translation, nested block, custom opening layout or inline details needs
-- an editor review before applying this step. Keep the site's existing assets,
-- headline, body, buttons and later sections.

WITH candidates AS MATERIALIZED (
  SELECT page.path, opening.id AS block_id, page.updated_at AS page_updated_at,
         '## Highlights' || char(10, 10) || trim(json_extract(list.data_json, '$.markdown')) AS details
  FROM organization site
  JOIN content_documents page ON page.organization_id = site.id
  JOIN content_blocks opening ON opening.document_id = page.id AND opening.position = 0 AND opening.type = 'media_text'
  JOIN content_blocks heading ON heading.document_id = page.id AND heading.position = 1 AND heading.type = 'heading'
  JOIN content_blocks list ON list.document_id = page.id AND list.position = 2 AND list.type = 'markdown'
  WHERE site.subdomain = 'pcl-labs' AND site.vertical = 'agency'
    AND page.kind = 'page' AND page.row_role = 'root' AND page.locale = 'en'
    AND page.path IN ('/healthcare', '/shopify', '/crypto', '/logistics', '/legal-practices')
    AND json_extract(heading.data_json, '$.text') = 'Highlights' AND heading.level = 2
    AND trim(json_extract(list.data_json, '$.markdown')) <> ''
    AND COALESCE(json_extract(opening.data_json, '$.layout'), 'standard') = 'standard'
    AND json_extract(opening.data_json, '$.details') IS NULL
    AND NOT EXISTS (SELECT 1 FROM content_documents translation WHERE translation.root_id = page.id)
    AND NOT EXISTS (SELECT 1 FROM content_blocks child WHERE child.document_id = page.id AND child.parent_block_id IS NOT NULL)
    AND (SELECT count(*) FROM content_blocks block WHERE block.document_id = page.id AND block.position IN (0, 1, 2)) = 3
)
UPDATE content_blocks AS opening
SET data_json = json_set(opening.data_json, '$.layout', 'wide_image', '$.tone', 'light', '$.stars', 'visible', '$.details', candidates.details),
    updated_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', candidates.page_updated_at, '+0.001 seconds'))
FROM candidates
WHERE opening.id = candidates.block_id
  AND (SELECT count(*) FROM candidates) = 5;

-- Remove the two source blocks only when the opening holds their exact copy.
WITH moved AS MATERIALIZED (
  SELECT heading.id AS heading_id, list.id AS list_id
  FROM organization site
  JOIN content_documents page ON page.organization_id = site.id
  JOIN content_blocks opening ON opening.document_id = page.id AND opening.position = 0 AND opening.type = 'media_text'
  JOIN content_blocks heading ON heading.document_id = page.id AND heading.position = 1 AND heading.type = 'heading'
  JOIN content_blocks list ON list.document_id = page.id AND list.position = 2 AND list.type = 'markdown'
  WHERE site.subdomain = 'pcl-labs' AND site.vertical = 'agency'
    AND page.kind = 'page' AND page.row_role = 'root' AND page.locale = 'en'
    AND page.path IN ('/healthcare', '/shopify', '/crypto', '/logistics', '/legal-practices')
    AND heading.level = 2 AND json_extract(heading.data_json, '$.text') = 'Highlights'
    AND json_extract(opening.data_json, '$.layout') = 'wide_image'
    AND opening.updated_at > page.updated_at
    AND json_extract(opening.data_json, '$.details') = '## Highlights' || char(10, 10) || trim(json_extract(list.data_json, '$.markdown'))
    AND NOT EXISTS (SELECT 1 FROM content_documents translation WHERE translation.root_id = page.id)
    AND NOT EXISTS (SELECT 1 FROM content_blocks child WHERE child.document_id = page.id AND child.parent_block_id IS NOT NULL)
    AND (SELECT count(*) FROM content_blocks block WHERE block.document_id = page.id AND block.position IN (0, 1, 2)) = 3
)
DELETE FROM content_blocks
WHERE (SELECT count(*) FROM moved) = 5
  AND id IN (SELECT heading_id FROM moved UNION ALL SELECT list_id FROM moved);

-- Use the same committed cache revision as an editor save, then advance the
-- document timestamp so a previously opened editor sees the update.
INSERT INTO public_resource_cache_invalidations (id, organization_id, reason, status, created_at, processed_at)
SELECT lower(hex(randomblob(16))), site.id, 'industry_page_wide_image', 'processed',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM organization site
JOIN content_documents page ON page.organization_id = site.id
JOIN content_blocks opening ON opening.document_id = page.id AND opening.position = 0 AND opening.type = 'media_text'
WHERE site.subdomain = 'pcl-labs' AND site.vertical = 'agency'
  AND page.kind = 'page' AND page.row_role = 'root' AND page.locale = 'en'
  AND page.path IN ('/healthcare', '/shopify', '/crypto', '/logistics', '/legal-practices')
  AND json_extract(opening.data_json, '$.layout') = 'wide_image' AND opening.updated_at > page.updated_at
GROUP BY site.id HAVING count(*) = 5;

UPDATE content_documents AS page
SET updated_at = opening.updated_at
FROM content_blocks opening JOIN organization site ON site.subdomain = 'pcl-labs' AND site.vertical = 'agency'
WHERE page.organization_id = site.id AND page.id = opening.document_id
  AND page.kind = 'page' AND page.row_role = 'root' AND page.locale = 'en'
  AND page.path IN ('/healthcare', '/shopify', '/crypto', '/logistics', '/legal-practices')
  AND opening.position = 0 AND opening.type = 'media_text'
  AND json_extract(opening.data_json, '$.layout') = 'wide_image' AND opening.updated_at > page.updated_at;

-- Read back five rows, each with its wide image settings and merged Highlights.
SELECT page.path, json_extract(opening.data_json, '$.layout') AS layout,
       json_extract(opening.data_json, '$.tone') AS tone, json_extract(opening.data_json, '$.stars') AS stars,
       json_extract(opening.data_json, '$.details') LIKE '## Highlights%' AS has_highlights
FROM organization site
JOIN content_documents page ON page.organization_id = site.id
JOIN content_blocks opening ON opening.document_id = page.id AND opening.position = 0 AND opening.type = 'media_text'
WHERE site.subdomain = 'pcl-labs' AND site.vertical = 'agency'
  AND page.kind = 'page' AND page.row_role = 'root' AND page.locale = 'en'
  AND page.path IN ('/healthcare', '/shopify', '/crypto', '/logistics', '/legal-practices')
ORDER BY page.path;
