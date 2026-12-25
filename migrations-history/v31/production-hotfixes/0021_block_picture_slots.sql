-- A block's pictures sit in the slots its type declares, and nowhere else.
-- Three slots were stored but drawn by no block, or by one block's own code:
--   featured    one picture beside a hero or contact CTA's words: a gallery of one.
--   decoration  line art the FAQ and services blocks each drew in their own
--               corner, which no editor could set: now the background of the
--               sections that draw one, with its position, size and opacity saved
--               as the place it had.
--   images.N    the two pictures beside a video feature, which nothing drew:
--               the video feature's gallery.
-- An offering page's top gallery is the offering's own photos, so pictures
-- copied onto its hero are removed: the product's image and gallery show there.
-- A hero is a banner: its words over a background. A hero elsewhere that set
-- pictures beside its words is an image-with-text block, its first picture the
-- block's image and its buttons the block's two links. A hero keeps no picture
-- caption or crop of its own.

INSERT INTO public_resource_cache_invalidations (id, organization_id, reason, status, created_at)
SELECT lower(hex(randomblob(16))), organization_id, 'block_picture_slots', 'pending', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (
  SELECT DISTINCT mp.organization_id FROM media_placements mp
  WHERE mp.owner_type = 'content_block' AND (mp.slot IN ('featured', 'decoration') OR mp.slot LIKE 'images.%')
  UNION
  SELECT DISTINCT mp.organization_id FROM media_placements mp
  JOIN content_blocks b ON b.id = mp.owner_id AND b.type = 'hero'
  JOIN content_documents d ON d.id = b.document_id
  JOIN content_documents root ON root.id = COALESCE(d.root_id, d.id)
  WHERE mp.owner_type = 'content_block' AND mp.slot IN ('gallery', 'featured') AND b.type = 'hero'
);--> statement-breakpoint
UPDATE media_placements SET slot = 'gallery', sort_order = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE owner_type = 'content_block' AND slot = 'featured'
  AND NOT EXISTS (SELECT 1 FROM media_placements g WHERE g.owner_type = 'content_block' AND g.owner_id = media_placements.owner_id AND g.slot = 'gallery');--> statement-breakpoint
UPDATE media_placements SET slot = 'gallery', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  sort_order = (SELECT MAX(g.sort_order) + 1 FROM media_placements g WHERE g.owner_type = 'content_block' AND g.owner_id = media_placements.owner_id AND g.slot = 'gallery')
WHERE owner_type = 'content_block' AND slot = 'featured'
  AND NOT EXISTS (SELECT 1 FROM media_placements g WHERE g.owner_type = 'content_block' AND g.owner_id = media_placements.owner_id AND g.slot = 'gallery' AND g.asset_id = media_placements.asset_id);--> statement-breakpoint
DELETE FROM media_placements WHERE owner_type = 'content_block' AND slot = 'featured';--> statement-breakpoint
DELETE FROM media_placements WHERE owner_type = 'content_block' AND slot = 'decoration'
  AND owner_id NOT IN (SELECT id FROM content_blocks WHERE type IN ('faq', 'page_grid', 'feature_grid', 'stat_grid', 'contact_form', 'social_posts'));--> statement-breakpoint
UPDATE content_blocks SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  data_json = json_set(COALESCE(data_json, '{}'), '$.background', CASE type
    WHEN 'faq' THEN json('{"position":"top_right","size":"third","opacity":20}')
    ELSE json('{"position":"bottom","size":"full_width","opacity":100}') END)
WHERE id IN (SELECT owner_id FROM media_placements WHERE owner_type = 'content_block' AND slot = 'decoration');--> statement-breakpoint
UPDATE media_placements SET slot = 'background', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE owner_type = 'content_block' AND slot = 'decoration';--> statement-breakpoint
UPDATE media_placements SET slot = 'gallery', sort_order = CAST(substr(slot, 8) AS INTEGER), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE owner_type = 'content_block' AND slot LIKE 'images.%'
  AND owner_id IN (SELECT id FROM content_blocks WHERE type = 'video_feature');--> statement-breakpoint
DELETE FROM media_placements WHERE owner_type = 'content_block' AND slot = 'gallery'
  AND owner_id IN (
    SELECT b.id FROM content_blocks b
    JOIN content_documents d ON d.id = b.document_id
    JOIN content_documents root ON root.id = COALESCE(d.root_id, d.id)
    WHERE b.type = 'hero' AND root.product_id IS NOT NULL
  );--> statement-breakpoint
UPDATE content_blocks SET data_json = json_set(data_json, '$.to_media_text', 1)
WHERE type = 'hero'
  AND EXISTS (SELECT 1 FROM media_placements mp WHERE mp.owner_type = 'content_block' AND mp.owner_id = content_blocks.id AND mp.slot = 'gallery')
  AND NOT EXISTS (SELECT 1 FROM content_documents d JOIN content_documents root ON root.id = COALESCE(d.root_id, d.id)
    WHERE d.id = content_blocks.document_id AND root.product_id IS NOT NULL);--> statement-breakpoint
UPDATE content_blocks SET data_json = json_set(data_json, '$.to_media_text', 1)
WHERE type = 'hero' AND id IN (SELECT source_block_id FROM content_blocks WHERE json_extract(data_json, '$.to_media_text') = 1);--> statement-breakpoint
UPDATE content_blocks SET data_json = json_set(data_json, '$.to_media_text', 1)
WHERE type = 'hero' AND source_block_id IN (SELECT id FROM content_blocks WHERE json_extract(data_json, '$.to_media_text') = 1);--> statement-breakpoint
DELETE FROM media_placements WHERE owner_type = 'content_block' AND slot = 'media'
  AND owner_id IN (SELECT id FROM content_blocks WHERE json_extract(data_json, '$.to_media_text') = 1);--> statement-breakpoint
UPDATE media_placements SET slot = 'media', sort_order = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE owner_type = 'content_block' AND slot = 'gallery'
  AND owner_id IN (SELECT id FROM content_blocks WHERE json_extract(data_json, '$.to_media_text') = 1)
  AND sort_order = (SELECT MIN(g.sort_order) FROM media_placements g WHERE g.owner_type = 'content_block' AND g.owner_id = media_placements.owner_id AND g.slot = 'gallery');--> statement-breakpoint
DELETE FROM media_placements WHERE owner_type = 'content_block' AND slot = 'gallery'
  AND owner_id IN (SELECT id FROM content_blocks WHERE json_extract(data_json, '$.to_media_text') = 1);--> statement-breakpoint
UPDATE content_blocks SET type = 'media_text', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  data_json = json_patch(data_json, json_object(
    'body', json_extract(data_json, '$.subtitle'), 'label', json_extract(data_json, '$.cta_label'), 'url', json_extract(data_json, '$.cta_url'),
    'to_media_text', NULL, 'subtitle', NULL, 'cta_label', NULL, 'cta_url', NULL, 'accent', NULL, 'rotating_accents', NULL, 'stars', NULL, 'align', NULL,
    'caption', NULL, 'image_ratio', NULL, 'image_position', NULL))
WHERE json_extract(data_json, '$.to_media_text') = 1;--> statement-breakpoint
UPDATE content_blocks SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  data_json = json_remove(data_json, '$.caption', '$.image_ratio', '$.image_position')
WHERE type = 'hero' AND (json_type(data_json, '$.caption') IS NOT NULL OR json_type(data_json, '$.image_ratio') IS NOT NULL OR json_type(data_json, '$.image_position') IS NOT NULL);
