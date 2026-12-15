import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { queryFirst } from '~/server/db'
import { cloudflareEnv } from '~/server/utils/api-response'
import { privateMediaPlacementSql } from '~/shared/media-placement-contract'

/**
 * A public image's file as it was uploaded, for a site that takes photos by
 * file and refuses Cloudflare's resized variants (Airbnb's editor: nothing
 * under 50 KB). Cloudflare Images keeps the upload but serves only variants
 * publicly; its Images binding reads the original. An image no public slot
 * holds is not found, as its variants would be private.
 */
export default defineHandler(async event => {
  const env = cloudflareEnv(event)
  const assetId = getRouterParam(event, 'asset_id', { decode: true })
  const notFound = () => new HTTPError({ statusCode: 404, message: 'Image not found', data: { code: 'MEDIA_NOT_FOUND', field: 'asset_id' } })
  if (!assetId) throw notFound()
  const asset = await queryFirst<{ cloudflare_image_id: string; mime_type: string | null }>(env.DB, `
    SELECT ma.cloudflare_image_id, ma.mime_type FROM media_assets ma
     WHERE ma.id = ? AND ma.status = 'active' AND ma.kind = 'image' AND ma.provider = 'cloudflare_images' AND ma.cloudflare_image_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM media_placements mp WHERE mp.asset_id = ma.id AND mp.organization_id = ma.organization_id AND mp.status = 'active' AND NOT ${privateMediaPlacementSql('mp')})`, [assetId])
  if (!asset) throw notFound()
  if (!env.IMAGES) throw new Error('The Cloudflare Images binding is required to read an original image')
  const original = await env.IMAGES.hosted.image(asset.cloudflare_image_id).bytes()
  if (!original) throw new Error(`Image ${assetId} has no original in Cloudflare Images`)
  return new Response(original, {
    headers: {
      'content-type': asset.mime_type ?? 'application/octet-stream',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    },
  })
})
