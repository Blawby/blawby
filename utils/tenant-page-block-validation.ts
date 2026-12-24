import { marked } from 'marked'
import { decodeHtmlEntities } from './markdown'
import { isSiteLink } from '../shared/site-link'
import { parsePricingAmount, pricingCalculatorConfig, pricingCalculatorRows } from '~/utils/pricing-calculator'
import { FAQ_BLOCK_SOURCES } from '../shared/faq-block'
import { videoDuration, videoUploadDate, youTubeVideoId } from '../shared/youtube-video'
import { isSupportedMediaPlacement } from '../shared/media-placement-contract'
import { SOCIAL_POSTS_BLOCK_DEFAULT, SOCIAL_POSTS_BLOCK_MAX, tenantPageBlockRegistry, type TenantPageBlock, type TenantPageBlockType, type TenantPageField } from './tenant-page-blocks'

// Checking a page's blocks parses their Markdown. The block registry is read by every dashboard document, so it does not load the parser.

const EMBEDDED_MEDIA_FIELDS = new Set(['asset_id', 'asset_ids', 'image_url', 'public_url', 'thumbnail_url', 'media'])

export function assertNoEmbeddedMediaFields(value: unknown, path = 'data'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoEmbeddedMediaFields(item, `${path}[${index}]`))
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (EMBEDDED_MEDIA_FIELDS.has(key)) throw new Error(`${path}.${key} must use the block media array.`)
    assertNoEmbeddedMediaFields(item, `${path}.${key}`)
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must be an object.')
  return value as Record<string, unknown>
}

function asString(value: unknown, label: string, required = false): string | null {
  if (value != null && typeof value !== 'string') throw new Error(label + ' must be a string.')
  const text = value?.trim()
  if (text) return text
  if (required) throw new Error(label + ' is required.')
  return null
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

/** A link a page cannot open, so an editor can say so in its own words. */
export class InvalidSiteLinkError extends Error {
  constructor() { super('Enter a valid link: HTTP or HTTPS, email, phone, SMS, a site path or an in-page anchor.') }
}

export function validateContentBlockData(type: string, data: Record<string, unknown>): Record<string, unknown> {
  const fields = tenantPageBlockRegistry()[type as TenantPageBlockType]?.fields
  if (!fields) throw new Error(`Block type ${type} is not registered.`)
  const checkLinks = (shape: Record<string, TenantPageField>, record: Record<string, unknown>) => {
    for (const [key, field] of Object.entries(shape)) {
      const value = record[key]
      if (field.kind === 'markdown' && typeof value === 'string') {
        marked.walkTokens(marked.lexer(value), token => {
          if (token.type === 'link' && !isSiteLink(token.href)
            || token.type === 'html' && [...token.text.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].some(match => !isSiteLink(decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '')))) {
            throw new InvalidSiteLinkError()
          }
        })
      }
      if (field.kind === 'url' && typeof value === 'string' && value) {
        const video = key === 'video_url' || type === 'video' && key === 'url'
        if (video && !youTubeVideoId(value)) throw new Error('Enter a YouTube video link.')
        if (!video && !isSiteLink(value)) throw new InvalidSiteLinkError()
      }
      if (field.of && value && typeof value === 'object') {
        for (const item of Array.isArray(value) ? value : [value]) if (item && typeof item === 'object') checkLinks(field.of, item as Record<string, unknown>)
      }
    }
  }
  checkLinks(fields, data)
  for (const key of Object.keys(data)) {
    const field = fields[key]
    if (!field || field.kind === 'media' || field.store === 'level') throw new Error(`${type}.${key} is not a stored field.`)
  }
  assertNoEmbeddedMediaFields(data, type)
  for (const [key, field] of Object.entries(fields)) {
    const value = data[key]
    if (value === undefined && !field.required) continue
    if (['text', 'markdown', 'url', 'enum'].includes(field.kind) && value !== undefined && value !== null && typeof value !== 'string') {
      throw new Error(`${type}.${key} must be a string.`)
    }
    if (field.kind === 'reference') {
      if (key.endsWith('_ids')) {
        if (field.required && (!Array.isArray(value) || value.length < (field.min ?? 1))) throw new Error(`${type}.${key} requires at least ${field.min ?? 1} item.`)
        if (value !== undefined && (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim()))) throw new Error(`${type}.${key} must be an array of non-empty strings.`)
      } else if (value !== undefined && value !== null && typeof value !== 'string') throw new Error(`${type}.${key} must be a string.`)
    }
    if (field.kind === 'calculator' && value !== undefined && value !== null) {
      for (const row of pricingCalculatorRows(pricingCalculatorConfig(value))) row.slice(1).forEach(value => parsePricingAmount(value))
    }
    if (field.kind !== 'list') continue
    if (field.required && (!Array.isArray(value) || value.length < (field.min ?? 1))) throw new Error(`${type}.${key} requires at least ${field.min ?? 1} item.`)
    if (!Array.isArray(value)) throw new Error(`${type}.${key} must be an array.`)
    if (!field.of) {
      if (value.some(item => typeof item !== 'string')) throw new Error(`${type}.${key} must be an array of strings.`)
      continue
    }
    if (value.some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw new Error(`${type}.${key} must be an array of objects.`)
    for (const [index, item] of (value as Record<string, unknown>[]).entries()) {
      for (const [itemKey, itemField] of Object.entries(field.of)) {
        const itemValue = item[itemKey]
        if (itemField.required && (typeof itemValue !== 'string' || !itemValue.trim())) throw new Error(`${type}.${key}[${index}].${itemKey} is required.`)
        if (itemValue !== undefined && itemValue !== null && ['text', 'markdown', 'url', 'enum'].includes(itemField.kind) && typeof itemValue !== 'string') {
          throw new Error(`${type}.${key}[${index}].${itemKey} must be a string.`)
        }
        if (itemField.kind === 'enum' && itemField.options && !itemField.options.some(option => option.value === itemValue)) {
          throw new Error(`${type}.${key}[${index}].${itemKey} must be one of: ${itemField.options.map(option => option.value).join(', ')}.`)
        }
      }
    }
  }
  // Testimonial grids select canonical read-only records; they never store copies.
  if (type === 'testimonial_grid') {
    if (data.items !== undefined) throw new Error(`${type}.items is not stored; reviews are read-only records.`)
  }
  if (type === 'faq') {
    if (!FAQ_BLOCK_SOURCES.some(source => source === data.source)) throw new Error('faq.source must select page_qa or organization_qa.')
  }
  if (type === 'social_posts') {
    // A new block shows six; a stored one keeps the number it was given.
    if (data.limit === undefined) data = { ...data, limit: SOCIAL_POSTS_BLOCK_DEFAULT }
    // An empty location choice is the organization-wide feed; so is an empty button.
    if (data.location_id === '') { const { location_id: _none, ...rest } = data; data = rest }
    if (data.call_to_action === null || data.call_to_action && typeof data.call_to_action === 'object' && !Array.isArray(data.call_to_action)
      && Object.values(data.call_to_action).every(part => typeof part === 'string' && !part.trim())) { const { call_to_action: _none, ...rest } = data; data = rest }
    const unknown = Object.keys(data).find(key => !['title', 'description', 'limit', 'location_id', 'call_to_action'].includes(key))
    if (unknown) throw new Error(`social_posts.${unknown} is not stored; the posts are read from the organization's feed.`)
    if (!Number.isInteger(data.limit) || (data.limit as number) < 1 || (data.limit as number) > SOCIAL_POSTS_BLOCK_MAX) {
      throw new Error(`social_posts.limit must be a whole number from 1 to ${SOCIAL_POSTS_BLOCK_MAX}.`)
    }
    if (data.location_id !== undefined && data.location_id !== null && (typeof data.location_id !== 'string' || !data.location_id.trim())) {
      throw new Error('social_posts.location_id must be a location id or null.')
    }
    if (data.call_to_action !== undefined && data.call_to_action !== null) {
      const action = data.call_to_action as Record<string, unknown>
      if (!action || typeof action !== 'object' || Array.isArray(action) || Object.keys(action).some(key => key !== 'label' && key !== 'url')
        || typeof action.label !== 'string' || !action.label.trim() || typeof action.url !== 'string' || !action.url.trim()) {
        throw new Error('social_posts.call_to_action must carry a label and a url.')
      }
    }
  }
  if (type === 'transcript' && (typeof data.markdown !== 'string' || !data.markdown.trim())) {
    throw new Error('transcript.markdown is required: paste the transcript text.')
  }
  if (type === 'video') {
    if (!youTubeVideoId(data.url)) throw new Error('video.url must be a YouTube video URL.')
    if (typeof data.title !== 'string' || !data.title.trim()) throw new Error('video.title is required.')
  }
  if (type === 'video_feature' && data.video_url && !youTubeVideoId(data.video_url)) {
    throw new Error('video_feature.video_url must be a YouTube video URL.')
  }
  if ((type === 'video' || type === 'video_feature') && data.upload_date && !videoUploadDate(data.upload_date)) {
    throw new Error(`${type}.upload_date must be a date written YYYY-MM-DD.`)
  }
  if ((type === 'video' || type === 'video_feature') && data.duration != null && data.duration !== '') {
    const duration = videoDuration(data.duration)
    if (!duration) throw new Error(`${type}.duration must be a length written 12:30, 1:02:03 or PT12M30S.`)
    data = { ...data, duration }
  }
  return { ...data }
}

export function normalizeTenantPageBlocks(value: unknown): TenantPageBlock[] {
  if (!Array.isArray(value)) throw new Error('blocks must be an array.')
  if (value.length > 50) throw new Error('A page may contain at most 50 blocks.')
  return value.map((rawBlock, index) => {
    const block = asRecord(rawBlock, 'blocks[' + index + ']')
    const type = asString(block.type, 'blocks[' + index + '].type', true) as TenantPageBlockType
    if (!Object.hasOwn(tenantPageBlockRegistry(), type)) throw new Error('blocks[' + index + '].type "' + type + '" is not registered.')
    const id = asString(block.id, 'blocks[' + index + '].id') || crypto.randomUUID()
    const sourceBlockId = block.source_block_id == null ? null : asString(block.source_block_id, 'blocks[' + index + '].source_block_id', true)
    const parentBlockId = block.parent_block_id == null ? null : asString(block.parent_block_id, 'blocks[' + index + '].parent_block_id', true)
    const position = block.position === undefined ? index : block.position
    if (typeof position !== 'number' || !Number.isSafeInteger(position)) throw new Error(`blocks[${index}].position must be an integer.`)
    const level = block.level ?? null
    if (level !== null && (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 6)) throw new Error(`blocks[${index}].level must be null or an integer from 1 to 6.`)
    const data = asRecord(block.data ?? {}, 'blocks[' + index + '].data')
    const media = block.media === undefined ? [] : block.media
    if (!Array.isArray(media)) throw new Error('blocks[' + index + '].media must be an array.')
    const normalizedMedia = media.map((rawMedia, mediaIndex) => {
      const item = asRecord(rawMedia, `blocks[${index}].media[${mediaIndex}]`)
      const assetId = asString(item.asset_id, `blocks[${index}].media[${mediaIndex}].asset_id`, true)!
      const slot = asString(item.slot, `blocks[${index}].media[${mediaIndex}].slot`, true)!
      return { asset_id: assetId, slot, sort_order: mediaIndex }
    })
    const canonicalSlot = type === 'gallery' ? 'gallery' : type === 'hero' || type === 'image' ? 'media' : null
    const declaredSlots = Object.values(tenantPageBlockRegistry()[type].fields)
      .filter(field => field.kind === 'media').map(field => field.slot)
    if (canonicalSlot && normalizedMedia.some(item => !declaredSlots.includes(item.slot) && !(type === 'hero' && item.slot.startsWith('parallax_') && isSupportedMediaPlacement({ owner_type: 'content_block', slot: item.slot })))) {
      throw new Error(`blocks[${index}].media must use a declared media slot for ${type} blocks: ${declaredSlots.join(', ')}.`)
    }
    if (canonicalSlot) {
      // Media references belong in the placement array, not block data.
      if (data.url !== undefined) throw new Error(`${type}.url must use the block media array.`)
      if (data.asset_id !== undefined) throw new Error(`${type}.asset_id must use the block media array.`)
    }
    if (byteLength(data) > 32 * 1024) throw new Error('blocks[' + index + '] exceeds the 32KB payload limit.')
    const normalized = validateContentBlockData(type, data)
    return { id, source_block_id: sourceBlockId, parent_block_id: parentBlockId, level, type, position, data: normalized, media: normalizedMedia }
  })
}
