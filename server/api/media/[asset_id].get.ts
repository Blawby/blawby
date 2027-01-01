import { defineHandler, HTTPError } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { queryFirst } from '~/server/db'
import { readsAgreementFile } from '~/server/domain/agreements'
import { cloudflareEnv } from '~/server/utils/api-response'
import { getPrivateR2Object } from '~/server/utils/cloudflare-r2'
import { MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import { PRIVATE_PHOTO_PREVIEW, PRIVATE_PHOTO_PREVIEW_EDGE, verifyFileLink } from '~/server/utils/private-media'
import { privateMediaPlacementSql } from '~/shared/media-placement-contract'

/**
 * A private file, for the holder of a link a read made after its access check
 * (`mediaLinks`). The link names the asset and when it stops working; anything
 * else, or an asset no private slot holds, is not found. A booking's agreement
 * also needs the person its link was made for to be able to read it now.
 */
export default defineHandler(async event => {
  const env = cloudflareEnv(event)
  const assetId = getRouterParam(event, 'asset_id', { decode: true })
  const query = getQuery(event)
  const rendition = query.rendition === PRIVATE_PHOTO_PREVIEW ? PRIVATE_PHOTO_PREVIEW : undefined
  const reader = typeof query.reader === 'string' ? query.reader : undefined
  const notFound = () => new HTTPError({ statusCode: 404, message: 'File not found', data: { code: 'MEDIA_NOT_FOUND', field: 'asset_id' } })
  if ((query.rendition !== undefined && !rendition) || (rendition && query.download !== undefined)
    || !assetId || !await verifyFileLink(env, assetId, query.exp, query.sig, { reader, rendition })) throw notFound()
  const asset = await queryFirst<{ r2_key: string; file_name: string | null; mime_type: string | null; agreement_conversation_id: string | null }>(env.DB, `
    SELECT ma.r2_key, ma.file_name, ma.mime_type,
        (SELECT m.conversation_id FROM media_placements mp JOIN messages m ON m.id = mp.owner_id AND m.organization_id = mp.organization_id
          WHERE mp.asset_id = ma.id AND mp.organization_id = ma.organization_id AND mp.owner_type = 'message' AND mp.slot = 'agreement') AS agreement_conversation_id
      FROM media_assets ma
     WHERE ma.id = ? AND ma.status = 'active' AND ma.provider = 'cloudflare_r2' AND ma.r2_key IS NOT NULL
       AND EXISTS (SELECT 1 FROM media_placements mp WHERE mp.asset_id = ma.id AND mp.organization_id = ma.organization_id AND mp.status = 'active' AND ${privateMediaPlacementSql('mp')}
         ${rendition ? `AND mp.owner_type = 'message' AND mp.slot = 'attachments'
           AND EXISTS (SELECT 1 FROM messages m WHERE m.id = mp.owner_id AND m.organization_id = mp.organization_id
             AND json_extract(m.payload_json, '$.task_outcome') = 1)` : ''})
       ${rendition ? `AND ma.kind = 'image' AND ma.mime_type = 'image/avif' AND max(ma.width, ma.height) > ${PRIVATE_PHOTO_PREVIEW_EDGE}` : ''}`, [assetId])
  if (!asset) throw notFound()
  if (asset.agreement_conversation_id !== null
    && (reader === undefined || !await readsAgreementFile(env, asset.agreement_conversation_id, assetId, reader))) throw notFound()
  const object = await getPrivateR2Object(env, asset.r2_key)
  if (!object) throw new Error(`Private file ${assetId} is missing from storage`)
  const fileName = (asset.file_name ?? 'file').replace(/[^A-Za-z0-9._-]/g, '-')
  const headers = {
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    // The link is the permission, as a Cloudflare signed image URL is: a tenant site's page may fetch it to draw the PDF.
    'access-control-allow-origin': '*',
  }
  if (rendition) {
    if (object.size > MAX_IMAGE_BYTES) {
      await object.body.cancel()
      throw new HTTPError({ statusCode: 413, message: 'The photo is too large to preview' })
    }
    const preview = await env.IMAGES.input(object.body)
      .transform({ width: PRIVATE_PHOTO_PREVIEW_EDGE, height: PRIVATE_PHOTO_PREVIEW_EDGE, fit: 'scale-down' })
      .output({ format: 'image/avif' })
    return preview.response({ headers: { ...headers, 'content-disposition': `inline; filename="${fileName}"` } })
  }
  return new Response(object.body, {
    headers: {
      ...headers,
      'content-type': asset.mime_type ?? object.httpMetadata?.contentType ?? 'application/octet-stream',
      'content-length': String(object.size),
      'content-disposition': `${query.download === '1' ? 'attachment' : 'inline'}; filename="${fileName}"`,
    },
  })
})
