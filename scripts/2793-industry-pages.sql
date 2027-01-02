-- Owner-run content step for #2793, after the Wide image tabs ship.
-- Run the statements as one D1 batch. Before applying, read the candidates
-- with the SELECT inside the opening CTE. Expect all five English pages with
-- the published Image with text, Highlights heading, and list in positions 0–2.
-- Any translation, nested block, custom opening layout or inline details needs
-- an editor review before applying this step. Keep the site's existing assets,
-- headline, body, buttons and later sections.
-- The review block draws the site's published reviews. The FAQ block keeps
-- its questions and source. A page without one reads its own published Q&A.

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
    AND NOT EXISTS (SELECT 1 FROM content_blocks review WHERE review.document_id = page.id AND review.type = 'testimonial_grid')
    AND (SELECT count(*) FROM content_blocks faq WHERE faq.document_id = page.id AND faq.type = 'faq') <= 1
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

-- Positions 1 and 2 are now free. The parent relation puts the two blocks
-- under the opening image while the document position sets their tab order.
WITH openings AS MATERIALIZED (
  SELECT opening.id, page.id AS document_id, opening.updated_at
  FROM organization site
  JOIN content_documents page ON page.organization_id = site.id
  JOIN content_blocks opening ON opening.document_id = page.id AND opening.position = 0 AND opening.type = 'media_text'
  WHERE site.subdomain = 'pcl-labs' AND site.vertical = 'agency'
    AND page.kind = 'page' AND page.row_role = 'root' AND page.locale = 'en'
    AND page.path IN ('/healthcare', '/shopify', '/crypto', '/logistics', '/legal-practices')
    AND json_extract(opening.data_json, '$.layout') = 'wide_image' AND opening.updated_at > page.updated_at
    AND NOT EXISTS (SELECT 1 FROM content_blocks block WHERE block.document_id = page.id AND block.position IN (1, 2))
)
INSERT INTO content_blocks (id, document_id, parent_block_id, type, position, data_json, created_at, updated_at)
SELECT lower(hex(randomblob(16))), document_id, id, 'testimonial_grid', 1, json_object('title', 'Customer Reviews'), updated_at, updated_at
FROM openings
WHERE (SELECT count(*) FROM openings) = 5
UNION ALL
SELECT lower(hex(randomblob(16))), document_id, id, 'faq', 2, json_object('title', 'FAQ', 'source', 'page_qa'), updated_at, updated_at
FROM openings
WHERE (SELECT count(*) FROM openings) = 5
  AND NOT EXISTS (SELECT 1 FROM content_blocks faq WHERE faq.document_id = openings.document_id AND faq.type = 'faq');

WITH reviews AS MATERIALIZED (
  SELECT review.document_id, review.parent_block_id, review.updated_at
  FROM organization site
  JOIN content_documents page ON page.organization_id = site.id
  JOIN content_blocks review ON review.document_id = page.id AND review.position = 1 AND review.type = 'testimonial_grid'
  WHERE site.subdomain = 'pcl-labs' AND site.vertical = 'agency'
    AND page.kind = 'page' AND page.row_role = 'root' AND page.locale = 'en'
    AND page.path IN ('/healthcare', '/shopify', '/crypto', '/logistics', '/legal-practices')
    AND review.parent_block_id IS NOT NULL AND review.updated_at > page.updated_at
)
UPDATE content_blocks AS faq
SET parent_block_id = reviews.parent_block_id, position = 2,
    data_json = json_set(faq.data_json, '$.title', 'FAQ'), updated_at = reviews.updated_at
FROM reviews
WHERE faq.document_id = reviews.document_id AND faq.type = 'faq' AND faq.parent_block_id IS NULL
  AND (SELECT count(*) FROM reviews) = 5;

-- Use the same committed cache revision as an editor save, then advance the
-- document timestamp so a previously opened editor sees the update.
INSERT INTO public_resource_cache_invalidations (id, organization_id, reason, status, created_at, processed_at)
SELECT lower(hex(randomblob(16))), site.id, 'industry_page_wide_image_tabs', 'processed',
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

-- Read back five rows, each with its wide image, merged Highlights and tabs.
SELECT page.path, json_extract(opening.data_json, '$.layout') AS layout,
       json_extract(opening.data_json, '$.tone') AS tone, json_extract(opening.data_json, '$.stars') AS stars,
       json_extract(opening.data_json, '$.details') LIKE '## Highlights%' AS has_highlights,
       json_extract(review.data_json, '$.title') AS review_tab,
       json_extract(faq.data_json, '$.title') AS faq_tab,
       json_extract(faq.data_json, '$.source') AS faq_source
FROM organization site
JOIN content_documents page ON page.organization_id = site.id
JOIN content_blocks opening ON opening.document_id = page.id AND opening.position = 0 AND opening.type = 'media_text'
JOIN content_blocks review ON review.document_id = page.id AND review.parent_block_id = opening.id AND review.position = 1 AND review.type = 'testimonial_grid'
JOIN content_blocks faq ON faq.document_id = page.id AND faq.parent_block_id = opening.id AND faq.position = 2 AND faq.type = 'faq'
WHERE site.subdomain = 'pcl-labs' AND site.vertical = 'agency'
  AND page.kind = 'page' AND page.row_role = 'root' AND page.locale = 'en'
  AND page.path IN ('/healthcare', '/shopify', '/crypto', '/logistics', '/legal-practices')
ORDER BY page.path;
