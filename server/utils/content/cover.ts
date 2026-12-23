import type { DbClient } from '~/server/db'
import { badRequest } from '~/server/utils/api-response'
import { buildSingleMediaPlacementQueries, hydrateMediaPlacementRefs } from '~/server/utils/media-asset-manager'

/**
 * A document's cover is its `cover` picture: the one `cover` placement on the
 * document, set by `cover_asset_id` on the article and page writes or by
 * set_media. A translation has no cover of its own; it shows its source's.
 *
 * The cover is drawn above an article's blocks, on its cards, in its email and
 * on its share card. Nothing else is a cover: an image block is a picture in
 * the text wherever it sits.
 */

export interface CoverMedia {
  asset_id: string
  public_url: string | null
  thumbnail_url: string | null
  kind: string | null
  alt_text: string | null
  width: number | null
  height: number | null
}

/** Columns for `attachCoverMedia`; pair with `coverJoinSql` on the same document alias. */
export const COVER_SELECT =
  `cover_placement.asset_id AS cover_asset_id, cover_asset.public_url AS cover_public_url, cover_asset.thumbnail_url AS cover_thumbnail_url,
      cover_asset.kind AS cover_kind, cover_asset.alt_text AS cover_alt_text, cover_asset.width AS cover_width, cover_asset.height AS cover_height`

/** The source document's id for the document aliased `document`: itself, or the root a translation represents. */
export function coverOwnerSql(document: string) {
  return `CASE WHEN ${document}.row_role = 'representation' THEN ${document}.root_id ELSE ${document}.id END`
}

/** Joins the cover placement and its active asset for the document aliased `document`. */
export function coverJoinSql(document: string) {
  return `LEFT JOIN media_placements cover_placement ON cover_placement.owner_type = 'content_document' AND cover_placement.owner_id = ${coverOwnerSql(document)}
      AND cover_placement.slot = 'cover' AND cover_placement.sort_order = 0 AND cover_placement.status = 'active'
    LEFT JOIN media_assets cover_asset ON cover_asset.id = cover_placement.asset_id AND cover_asset.status = 'active'`
}

type CoverColumns = {
  cover_asset_id?: unknown
  cover_public_url?: unknown
  cover_thumbnail_url?: unknown
  cover_kind?: unknown
  cover_alt_text?: unknown
  cover_width?: unknown
  cover_height?: unknown
}

const text = (value: unknown) => typeof value === 'string' ? value : null
const size = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null

/** Lifts the `cover_*` columns selected by `COVER_SELECT` into one `cover` value, or `null` when the document has no cover. */
export function attachCoverMedia<T extends CoverColumns>(record: T): T & { cover: CoverMedia | null } {
  const {
    cover_asset_id: assetId, cover_public_url: publicUrl, cover_thumbnail_url: thumbnailUrl,
    cover_kind: kind, cover_alt_text: altText, cover_width: width, cover_height: height,
    ...rest
  } = record
  return {
    ...(rest as T),
    cover: typeof assetId === 'string' && assetId
      ? { asset_id: assetId, public_url: text(publicUrl), thumbnail_url: text(thumbnailUrl), kind: text(kind), alt_text: text(altText), width: size(width), height: size(height) }
      : null,
  }
}

/** The document's cover set to one picture of the business, or cleared: `cover_asset_id` on an article or page write. */
export async function documentCoverQueries(db: DbClient, input: { organizationId: string; documentId: string; assetId: string | null | undefined; now: string; current?: string | null }) {
  if (input.assetId === undefined || input.assetId === (input.current ?? null)) return []
  const assetId = input.assetId === null ? null : input.assetId.trim()
  if (assetId === '') badRequest('cover_asset_id must name a picture, or be null to remove the cover')
  if (assetId) await hydrateMediaPlacementRefs(db, { organizationId: input.organizationId, refs: [{ asset_id: assetId, slot: 'cover' }], allowedKinds: ['image'], fieldName: 'cover_asset_id' })
  return buildSingleMediaPlacementQueries({ organizationId: input.organizationId,
    placement: { owner_type: 'content_document', owner_id: input.documentId, slot: 'cover' },
    media: assetId ? [{ asset_id: assetId }] : [], now: input.now })
}
