import { STAY_SETUP_MIN_PHOTOS } from '../../../shared/stay-home-setup.ts'

/** The photos a home needs before it is published, in its gallery. */
export async function addHomePhotos(db: D1Database, organizationId: string, productId: string) {
  await db.batch(Array.from({ length: STAY_SETUP_MIN_PHOTOS }, (_, index) => `${productId}-photo-${index}`).flatMap((id, index) => [
    db.prepare("INSERT INTO media_assets (id, organization_id, kind, provider, source, public_url, mime_type, status) VALUES (?, ?, 'image', 'cloudflare_r2', 'uploaded', ?, 'image/jpeg', 'active')").bind(id, organizationId, `https://media.example.test/${id}.jpg`),
    db.prepare("INSERT INTO media_placements (id, organization_id, owner_type, owner_id, slot, asset_id, sort_order) VALUES (?, ?, 'product', ?, 'gallery', ?, ?)").bind(`${id}-placement`, organizationId, productId, id, index),
  ]))
}
