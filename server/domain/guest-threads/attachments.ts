import { HTTPError } from 'nitro'
import { platformText } from '~/shared/platform-locales'
import { d1JsonStringSet, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { buildMediaPlacementInsertQuery, deleteMediaAsset } from '~/server/utils/media-asset-manager'
import { MAX_IMAGE_BYTES, RESOLVED_MEDIA_IMAGE_TYPES, readBoundedStream, sniffMediaMimeType } from '~/server/utils/media-mime'
import { sanitizeFilename, uploadResolvedMediaToAssetStore, type UploadResolvedMediaInput } from '~/server/utils/media-upload'
import { mediaLinks, privatePhotoPreviewLink, type MediaLinkEnv as PhotoLinkEnv } from '~/server/utils/private-media'
import type { InboxFile } from '~/shared/messages-contract'
import type { GuestThreadEntryAttachmentViewModel } from './types'

/*
  The photos a message carries. Each is an ordinary media asset, placed on the
  message it was sent with (`message` / `attachments`), so it has the
  same storage, deletion and tenant scope as every other picture. The slot is
  private: each photo is stored as a private image, readers get links that
  expire, and the media library leaves it out, because it is the
  conversation's, not the website's.
*/

const MESSAGE_PHOTOS = { owner_type: 'message', slot: 'attachments' } as const

export const MAX_MESSAGE_PHOTOS = 10

/** A message in any conversation, or a task someone closed with photos. */

/** The rules every message photo meets, however it arrived: count, size and real image type. */
export function assertMessagePhotos(photos: MessagePhoto[], max = MAX_MESSAGE_PHOTOS): Array<MessagePhoto & { contentType: string }> {
  if (photos.length > max) throw new MessagePhotoRejection(`A message can carry at most ${max} photos.`)
  return photos.map((photo) => {
    if (photo.bytes.byteLength > MAX_IMAGE_BYTES) throw new MessagePhotoRejection(`${photo.filename} is larger than 10 MB.`)
    const contentType = sniffMediaMimeType(photo.bytes)
    if (!MESSAGE_PHOTO_TYPES.has(contentType)) throw new MessagePhotoRejection(`${photo.filename} is not a JPEG, PNG, WebP, GIF or AVIF photo.`)
    return { ...photo, contentType }
  })
}
// Photos, not drawings: an SVG is a document, and nobody sends one as a photo.
const MESSAGE_PHOTO_TYPES = new Set([...RESOLVED_MEDIA_IMAGE_TYPES].filter(type => type !== 'image/svg+xml'))
const TASK_PHOTO_CONVERSION_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
// Cloudflare Images limits AVIF dimensions to 1,200 pixels.
const TASK_PHOTO_AVIF_MAX_EDGE = 1200

/** A photo a message cannot carry. The message is the one the sender reads. */
export class MessagePhotoRejection extends Error {}

export interface MessagePhoto {
  bytes: Uint8Array<ArrayBuffer>
  filename: string
}

async function toAvif(images: ImagesBinding | undefined, photo: MessagePhoto) {
  if (!images) throw new HTTPError({ statusCode: 503, message: 'Photo uploads are unavailable in this environment.', data: { code: 'IMAGE_UPLOAD_UNAVAILABLE' } })
  let bytes: Uint8Array<ArrayBuffer> | null
  try {
    const result = await images.input(new Blob([photo.bytes]).stream())
      .transform({ width: TASK_PHOTO_AVIF_MAX_EDGE, height: TASK_PHOTO_AVIF_MAX_EDGE, fit: 'scale-down' })
      .output({ format: 'image/avif' })
    bytes = await readBoundedStream(result.image(), MAX_IMAGE_BYTES)
  } catch (cause) {
    throw new HTTPError({ statusCode: 502, message: `${photo.filename} could not be prepared for upload.`, data: { code: 'PHOTO_CONVERSION_FAILED' }, cause })
  }
  if (!bytes) throw new MessagePhotoRejection(`${photo.filename} could not be converted to an AVIF photo within 10 MB.`)
  if (sniffMediaMimeType(bytes) !== 'image/avif') {
    throw new HTTPError({ statusCode: 502, message: `${photo.filename} could not be converted to an AVIF photo.`, data: { code: 'PHOTO_CONVERSION_FAILED' } })
  }
  const stem = sanitizeFilename(photo.filename).replace(/\.[^.]+$/, '').slice(0, 115)
  return { bytes, contentType: 'image/avif', filename: `${stem}.avif` }
}

/** Host file identities keep a replay independent of an expiring download URL. */
export type MessagePhotoInput = MessagePhoto[] | { sourceIds: string[]; resolve: () => Promise<MessagePhoto[]> }

export function messagePhotoCount(photos: MessagePhotoInput): number {
  return Array.isArray(photos) ? photos.length : photos.sourceIds.length
}

export async function messagePhotoHashes(photos: MessagePhoto[]): Promise<string[]> {
  return await Promise.all(photos.map(async ({ bytes }) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')))
}

type Uploader = { source: 'uploaded'; userId: string } | { source: 'external'; userId: null }

/** What a message says in a preview line: its words, or what it sent when it has none. */
export function messagePreview(body: string | null | undefined, photoCount: number, locale = 'en'): string {
  if (body?.trim()) return body
  if (photoCount === 1) return platformText(locale, 'cms.message_sent_photo')
  if (photoCount > 1) return platformText(locale, 'cms.message_sent_photos', { count: photoCount })
  return platformText(locale, 'cms.message_sent_file')
}

/** Whether a file a guest sent can be kept as one of a message's photos. */
export function isMessagePhoto(bytes: Uint8Array): boolean {
  return bytes.byteLength <= MAX_IMAGE_BYTES && MESSAGE_PHOTO_TYPES.has(sniffMediaMimeType(bytes))
}

/**
 * What a guest sent, split into the photos the message keeps and the names of
 * the files it cannot show, which the message records so nothing goes missing
 * without a word.
 */
export function sortGuestFiles(files: MessagePhoto[]): { photos: MessagePhoto[]; unshown: string[] } {
  const photos: MessagePhoto[] = []
  const unshown: string[] = []
  for (const file of files) {
    if (photos.length < MAX_MESSAGE_PHOTOS && isMessagePhoto(file.bytes)) photos.push(file)
    else unshown.push(file.filename)
  }
  return { photos, unshown }
}

/**
 * Puts a guest's photos on the message they arrived with. A redelivered
 * message that already has them stores nothing a second time.
 */
export async function attachGuestPhotos(
  db: DbClient,
  env: UploadResolvedMediaInput['env'],
  organizationId: string,
  entryId: string,
  photos: MessagePhoto[],
  uploader: Uploader = { source: 'external', userId: null },
): Promise<void> {
  if (!photos.length) return
  if (await hasMessagePhotos(db, entryId)) return
  const assetIds = await uploadMessagePhotos(db, env, organizationId, photos, uploader)
  try {
    await executeBatch(db, messagePhotoPlacements(organizationId, entryId, assetIds, new Date().toISOString()), { operation: 'guest message photos' })
  } catch (error) {
    let saved: {asset_id:string}[]
    try {
      saved = await queryAll<{asset_id:string}>(db, "SELECT asset_id FROM media_placements WHERE organization_id=? AND owner_type='message' AND owner_id=? AND slot='attachments'", [organizationId, entryId])
    } catch (readError) {
      throw new AggregateError([error, readError], 'The attachment commit could not be read; its photos have been retained', { cause: readError })
    }
    const retained = new Set(saved.map(photo => photo.asset_id))
    await discardMessagePhotos(db, env, organizationId, assetIds.filter(id => !retained.has(id)), uploader.userId, error)
    if (assetIds.every(id => retained.has(id))) return
    throw error
  }
}

/**
 * Stores the photos and returns their asset ids, in order. Nothing places them:
 * the caller links them to the message in the same batch that writes it, and
 * hands them to `discardMessagePhotos` if that batch fails.
 */
export async function uploadMessagePhotos(
  db: DbClient,
  env: UploadResolvedMediaInput['env'],
  organizationId: string,
  photos: MessagePhoto[],
  uploader: Uploader,
  /** A turnover checklist's message carries one photo per item besides its note's. */
  max = MAX_MESSAGE_PHOTOS,
  options?: { normalizeToAvif?: boolean },
): Promise<string[]> {
  const checked = assertMessagePhotos(photos, max)

  const assetIds: string[] = []
  try {
    for (const input of checked) {
      const photo = options?.normalizeToAvif && TASK_PHOTO_CONVERSION_TYPES.has(input.contentType)
        ? await toAvif(env.IMAGES, input)
        : input
      const uploaded = await uploadResolvedMediaToAssetStore({
        db, env, organizationId,
        ...uploader,
        buffer: photo.bytes,
        contentType: photo.contentType,
        filename: photo.filename,
        kind: 'image',
        fileSize: photo.bytes.byteLength,
        placement: MESSAGE_PHOTOS,
      })
      assetIds.push(uploaded.assetId)
    }
  } catch (error) {
    await discardMessagePhotos(db, env, organizationId, assetIds, uploader.userId, error)
    throw error
  }
  return assetIds
}

/** The placements that put the photos on their message, for the batch that writes it. */
export function messagePhotoPlacements(organizationId: string, messageId: string, assetIds: string[], createdAt: string): BatchQuery[] {
  return assetIds.map((assetId, sortOrder) => buildMediaPlacementInsertQuery({
    organizationId,
    ownerType: 'message',
    ownerId: messageId,
    slot: 'attachments',
    assetId,
    sortOrder,
    createdAt,
  }))
}

/**
 * Removes photos whose message was never written. `cause` is why: it is what
 * the caller rethrows, and a cleanup that also fails is reported beside it.
 */
export async function discardMessagePhotos(
  db: DbClient,
  env: UploadResolvedMediaInput['env'],
  organizationId: string,
  assetIds: string[],
  userId: string | null,
  cause: unknown,
): Promise<void> {
  const failures: unknown[] = []
  for (const assetId of assetIds) {
    try {
      await deleteMediaAsset(db, env, assetId, organizationId, userId)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError([cause, ...failures], 'Message photos could not be cleaned up after the message failed')
}

export interface MessagePhotoRow {
  owner_id: string
  id: string
  kind: string
  provider: string
  cloudflare_image_id: string | null
  public_url: string | null
  thumbnail_url: string | null
  alt_text: string | null
  width: number | null
  height: number | null
  mime_type?: string | null
}

export function messagePhotoRowsSql(scope: string, from = '', columns = '', order = 'mp.owner_id, mp.sort_order') {
  return `
    SELECT mp.owner_id, ma.id, ma.kind, ma.provider, ma.cloudflare_image_id, ma.public_url, ma.thumbnail_url, ma.alt_text, ma.width, ma.height${columns}
      FROM media_placements mp
      JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id
      ${from}
     WHERE ${scope} AND mp.slot = 'attachments' AND mp.status = 'active'
       AND ma.status = 'active' AND ma.kind <> 'file'
     ORDER BY ${order}
  `
}

/** The documents a message carries beside its photos: a job applicant's résumé and cover letter. */
export function messageFileRowsSql(scope: string) {
  return `
    SELECT mp.owner_id, ma.id, ma.kind, ma.provider, ma.cloudflare_image_id, ma.public_url, ma.thumbnail_url, ma.file_name, ma.file_size
      FROM media_placements mp
      JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id
     WHERE ${scope} AND mp.slot = 'attachments' AND mp.status = 'active'
       AND ma.status = 'active' AND ma.kind = 'file'
     ORDER BY mp.owner_id, mp.sort_order
  `
}

export interface MessageFileRow extends Pick<MessagePhotoRow, 'owner_id' | 'id' | 'kind' | 'provider' | 'cloudflare_image_id' | 'public_url' | 'thumbnail_url'> {
  file_name: string | null
  file_size: number | null
}

/** Each message's documents, linked for a reader the caller already let into its conversation. */
export async function groupMessageFiles(env: PhotoLinkEnv, rows: MessageFileRow[]): Promise<Map<string, InboxFile[]>> {
  const files = new Map<string, InboxFile[]>()
  const linked = await Promise.all(rows.map(row => mediaLinks(env, row, MESSAGE_PHOTOS)))
  rows.forEach((row, index) => {
    const list = files.get(row.owner_id) ?? []
    list.push({ id: row.id, name: row.file_name ?? 'file', size: row.file_size, url: linked[index]!.url })
    files.set(row.owner_id, list)
  })
  return files
}

/** A résumé, cover letter or portfolio: PDF or Word, as the bytes say, not the name. */
const MESSAGE_DOCUMENT_TYPES = new Set(['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
export const MAX_MESSAGE_DOCUMENTS = 3
const MAX_MESSAGE_DOCUMENT_BYTES = 10 * 1024 * 1024

/**
 * Stores a message's documents privately and returns their asset ids, in order.
 * As with photos, the caller places them in the batch that writes the message
 * and hands them to `discardMessagePhotos` if that batch fails.
 */
export async function uploadMessageDocuments(
  db: DbClient,
  env: UploadResolvedMediaInput['env'],
  organizationId: string,
  documents: MessagePhoto[],
  uploader: Uploader,
): Promise<string[]> {
  if (documents.length > MAX_MESSAGE_DOCUMENTS) throw new MessagePhotoRejection(`Attach at most ${MAX_MESSAGE_DOCUMENTS} files.`)
  const checked = documents.map((document) => {
    if (document.bytes.byteLength > MAX_MESSAGE_DOCUMENT_BYTES) throw new MessagePhotoRejection(`${document.filename} is larger than 10 MB.`)
    const contentType = sniffMediaMimeType(document.bytes)
    if (!MESSAGE_DOCUMENT_TYPES.has(contentType)) throw new MessagePhotoRejection(`${document.filename} is not a PDF or Word document.`)
    return { ...document, contentType }
  })
  const assetIds: string[] = []
  try {
    for (const document of checked) {
      const uploaded = await uploadResolvedMediaToAssetStore({
        db, env, organizationId, ...uploader,
        buffer: document.bytes, contentType: document.contentType, filename: document.filename,
        kind: 'file', fileSize: document.bytes.byteLength, placement: MESSAGE_PHOTOS,
      })
      assetIds.push(uploaded.assetId)
    }
  } catch (error) {
    await discardMessagePhotos(db, env, organizationId, assetIds, uploader.userId, error)
    throw error
  }
  return assetIds
}

export function messagePhotosQuery(messageIds: string[]): BatchQuery {
  return { query: messagePhotoRowsSql("mp.owner_type = 'message' AND mp.owner_id IN (SELECT value FROM json_each(?))"), params: [d1JsonStringSet(messageIds)] }
}


/** A photo's links for a reader the caller already let into its conversation. */
export async function messagePhotoLinks(env: PhotoLinkEnv, row: MessagePhotoRow) {
  return await mediaLinks(env, row, MESSAGE_PHOTOS)
}

export async function groupMessagePhotos(env: PhotoLinkEnv, rows: MessagePhotoRow[], hasTaskOutcome?: (ownerId: string) => boolean): Promise<Map<string, GuestThreadEntryAttachmentViewModel[]>> {
  const photos = new Map<string, GuestThreadEntryAttachmentViewModel[]>()
  const linked = await Promise.all(rows.map(row => Promise.all([
    messagePhotoLinks(env, row), hasTaskOutcome?.(row.owner_id) ? privatePhotoPreviewLink(env, row) : undefined,
  ])))
  rows.forEach((row, index) => {
    const [links, previewUrl] = linked[index]!
    const list = photos.get(row.owner_id) ?? []
    list.push({ id: row.id, url: links.url, thumbnailUrl: links.thumbnail_url ?? links.url, ...(previewUrl ? { previewUrl } : {}), alt: row.alt_text, width: row.width, height: row.height })
    photos.set(row.owner_id, list)
  })
  return photos
}

/** Each message's photos, in the order they were sent, for a reader of their conversation. */
export async function listMessagePhotos(db: DbClient, env: PhotoLinkEnv, messageIds: string[]) {
  if (!messageIds.length) return new Map<string, GuestThreadEntryAttachmentViewModel[]>()
  const { query, params } = messagePhotosQuery(messageIds)
  return await groupMessagePhotos(env, await queryAll<MessagePhotoRow>(db, query, params))
}

/** Whether a message already carries its photos: a redelivery stores nothing twice. */
export async function hasMessagePhotos(db: DbClient, messageId: string): Promise<boolean> {
  return Boolean(await queryFirst(db, "SELECT 1 FROM media_placements WHERE owner_type = 'message' AND owner_id = ? AND slot = 'attachments' AND status = 'active' LIMIT 1", [messageId]))
}
