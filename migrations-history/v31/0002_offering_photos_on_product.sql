-- An offering's photos have one owner: the product's image and gallery. An
-- offering's page (a root content_document with product_id) held its own cover
-- and gallery, which the Catalog, Today, bookings and MCP never read, so
-- North Carolina Legal Services' six practice areas showed "No photo" in the
-- dashboard while their pages had photographs. Production (blawby-production-v31)
-- on 2026-11-30: 6 product pages, all NCLS, none of whose products had a photo.
--
-- Each page's cover, or else its first gallery photo, becomes the product's
-- image where the product has none; every other page photo joins the product's
-- gallery after its own, in the page's order. The page's cover and gallery are
-- then removed; its social card stays. The writer refuses them from now on.

-- Sites whose pages change get a pending cache invalidation, as an editor write would. Taken before the moves.
INSERT INTO public_resource_cache_invalidations (id, organization_id, reason, status, created_at)
SELECT lower(hex(randomblob(16))), organization_id, 'offering_photos_on_product', 'pending', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (
  SELECT DISTINCT d.organization_id FROM content_documents d
  JOIN media_placements mp ON mp.organization_id = d.organization_id AND mp.owner_type = 'content_document' AND mp.owner_id = d.id
  WHERE d.product_id IS NOT NULL AND mp.slot IN ('cover', 'gallery') AND mp.status = 'active'
);--> statement-breakpoint
INSERT INTO media_placements (id, organization_id, owner_type, owner_id, slot, asset_id, sort_order, status)
SELECT lower(hex(randomblob(16))), d.organization_id, 'product', d.product_id, 'image',
  (SELECT mp.asset_id FROM media_placements mp
    WHERE mp.organization_id = d.organization_id AND mp.owner_type = 'content_document' AND mp.owner_id = d.id
      AND mp.slot IN ('cover', 'gallery') AND mp.status = 'active'
    ORDER BY CASE mp.slot WHEN 'cover' THEN 0 ELSE 1 END, mp.sort_order LIMIT 1), 0, 'active'
FROM content_documents d
WHERE d.product_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM media_placements mp WHERE mp.organization_id = d.organization_id AND mp.owner_type = 'content_document'
    AND mp.owner_id = d.id AND mp.slot IN ('cover', 'gallery') AND mp.status = 'active')
  AND NOT EXISTS (SELECT 1 FROM media_placements i WHERE i.organization_id = d.organization_id AND i.owner_type = 'product'
    AND i.owner_id = d.product_id AND i.slot = 'image' AND i.status = 'active');--> statement-breakpoint
INSERT INTO media_placements (id, organization_id, owner_type, owner_id, slot, asset_id, sort_order, status)
SELECT lower(hex(randomblob(16))), d.organization_id, 'product', d.product_id, 'gallery', mp.asset_id,
  (SELECT COALESCE(MAX(g.sort_order) + 1, 0) FROM media_placements g WHERE g.owner_type = 'product' AND g.owner_id = d.product_id AND g.slot = 'gallery')
    + row_number() OVER (PARTITION BY d.id ORDER BY CASE mp.slot WHEN 'cover' THEN 0 ELSE 1 END, mp.sort_order) - 1,
  'active'
FROM content_documents d
JOIN media_placements mp ON mp.organization_id = d.organization_id AND mp.owner_type = 'content_document' AND mp.owner_id = d.id
WHERE d.product_id IS NOT NULL AND mp.slot IN ('cover', 'gallery') AND mp.status = 'active'
  AND NOT EXISTS (SELECT 1 FROM media_placements p WHERE p.organization_id = d.organization_id AND p.owner_type = 'product'
    AND p.owner_id = d.product_id AND p.asset_id = mp.asset_id AND p.slot IN ('image', 'gallery'))
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM media_placements
WHERE owner_type = 'content_document' AND slot IN ('cover', 'gallery')
  AND owner_id IN (SELECT id FROM content_documents WHERE product_id IS NOT NULL);
