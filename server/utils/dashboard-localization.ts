import { HTTPError } from 'nitro'
import type { CloudflareEnv } from '~/server/utils/auth'
import { getTenantPageById, listTenantPages, createTenantPage, updateTenantPage } from '~/server/utils/content/pages'
import { getLocalizationForAuthoring, putLocalizationForAuthoring } from '~/server/utils/localization'
import { getContentDocumentById, getContentEditorSnapshotForDocument } from '~/server/utils/content/documents'
import { platformText } from '~/shared/platform-locales'
import type { DbClient } from '~/server/db'
import { isRecord } from '~/server/utils/type-guards'
import {
  alignTenantPageTranslationBlocks, createTenantPageTranslationBlocks, tenantPageLocalizedTextFields, tenantPageTranslationSourceBlockId, writeTenantPageLocalizedText, type TenantPageBlock,
} from '~/utils/tenant-page-blocks'

export interface TranslationField { key: string; kind?: 'text' | 'string-list' }
/** What a translation editor shows: each field's text, or its lines for a list. */
export type TranslationValues = Record<string, string | string[]>
export interface TranslationTarget { organizationId: string; resourceType: string; resourceId: string; locale: string; fields: readonly TranslationField[] }

const pageKey = (blockId: string, path: readonly (string | number)[]) => `content:${blockId}:${path.join('.')}`
const present = (value: unknown) => typeof value === 'string' && value.trim() !== '' || Array.isArray(value) && value.length > 0
const notFound = (cause: unknown) => isRecord(cause) && cause.statusCode === 404

async function readPages(db: DbClient, organizationId: string, locale: string | null, pageId: string) {
  const summary = (await listTenantPages(db, organizationId, { locale })).find(page => page.page_id === pageId)
  return summary ? await getTenantPageById(db, summary.id, { organizationId }) : null
}

async function readPageTranslation(db: DbClient, target: TranslationTarget) {
  const source = await readPages(db, target.organizationId, null, target.resourceId)
  if (!source) throw new HTTPError({ statusCode: 404, message: 'The source page is unavailable.' })
  const variant = await readPages(db, target.organizationId, target.locale, target.resourceId)
  const blocks = variant ? alignTenantPageTranslationBlocks(source.blocks, variant.blocks) : createTenantPageTranslationBlocks(source.blocks)
  return { source, variant, blocks }
}

type ArticleBlock = Pick<TenantPageBlock, 'type' | 'data'> & { id?: string; level?: number | null; media?: Array<{ asset_id: string; slot: string; sort_order?: number }> }
/** A field of an article's section: its place in the article and its path inside the block. */
export const articleBlockKey = (index: number, path: readonly (string | number)[]) => `content:${index}:${path.join('.')}`
export const articleTextFields = (block: ArticleBlock, locale?: string) => tenantPageLocalizedTextFields(block as TenantPageBlock, locale)
const translatesBlocks = (target: TranslationTarget) => target.resourceType === 'content_document' && target.fields.some(field => field.key.startsWith('content:'))

/** An article's sections in another language: the source's own, in order, each text the one its stored translation holds or blank. */
async function readArticleBlocks(db: DbClient, target: TranslationTarget, stored: unknown) {
  const root = await getContentDocumentById(db, target.resourceId)
  if (!root || root.organization_id !== target.organizationId) throw new HTTPError({ statusCode: 404, message: 'The source article is unavailable.' })
  const source = (await getContentEditorSnapshotForDocument(db, root)).blocks as unknown as ArticleBlock[]
  const prior = Array.isArray(stored) ? stored as ArticleBlock[] : []
  const blocks = source.map((block, index): ArticleBlock => {
    const translated = prior[index]?.type === block.type ? prior[index] : undefined
    const copy: ArticleBlock = { type: block.type, level: block.level ?? null, data: structuredClone(block.data), id: translated?.id ?? crypto.randomUUID(),
      media: (block.media ?? []).map(({ asset_id, slot, sort_order }) => ({ asset_id, slot, sort_order })) }
    const texts = new Map(translated ? articleTextFields(translated).map(field => [field.path.join('.'), field.value]) : [])
    for (const field of articleTextFields(copy)) writeTenantPageLocalizedText(copy as TenantPageBlock, field.path, texts.get(field.path.join('.')) ?? '')
    return copy
  })
  return { source, blocks }
}

/** The generic resources' fields are dotted paths into the stored translation; a list is its strings, one to a line. */
const at = (values: unknown, key: string) => key.split('.').reduce<unknown>((value, part) => isRecord(value) ? value[part] : undefined, values)

export async function readTranslation(env: CloudflareEnv, db: DbClient, target: TranslationTarget): Promise<{ values: TranslationValues; revision?: string }> {
  if (target.resourceType === 'page') {
    const { source, variant, blocks } = await readPageTranslation(db, target)
    const values: TranslationValues = {}
    if (variant) { values.title = variant.title; if (variant.summary) values.summary = variant.summary }
    for (const sourceBlock of source.blocks) {
      const block = blocks.find(candidate => tenantPageTranslationSourceBlockId(candidate) === sourceBlock.id)
      if (!block) throw new Error(`The translation for source block ${sourceBlock.id} is unavailable.`)
      for (const field of tenantPageLocalizedTextFields(block)) values[pageKey(sourceBlock.id, field.path)] = field.value
    }
    return { values }
  }
  let stored: Record<string, unknown> = {}
  let revision: string | undefined
  try {
    const found = await getLocalizationForAuthoring(env, db, target.organizationId, target.resourceType, target.resourceId, target.locale) as Record<string, unknown>
    if (target.resourceType === 'content_document') { stored = found; if (typeof found.updated_at === 'string') revision = found.updated_at }
    else if (isRecord(found.values)) stored = found.values
  } catch (cause) {
    // A language with no translation yet starts empty.
    if (!notFound(cause)) throw cause
  }
  const values: TranslationValues = {}
  if (translatesBlocks(target)) {
    const { blocks } = await readArticleBlocks(db, target, stored.content_blocks)
    blocks.forEach((block, index) => { for (const field of articleTextFields(block)) values[articleBlockKey(index, field.path)] = field.value })
  }
  if (target.resourceType === 'product') {
    const details = isRecord(stored.details) ? stored.details : {}
    for (const [key, value] of Object.entries({ ...stored, ...Object.fromEntries(Object.entries(details).map(([handle, value]) => [`detail:${handle}`, value])) })) {
      if (key !== 'details' && (typeof value === 'string' || Array.isArray(value))) values[key] = value as string | string[]
    }
    return { values }
  }
  for (const field of target.fields) {
    if (field.key.startsWith('content:')) continue
    const value = at(stored, field.key)
    values[field.key] = field.kind === 'string-list' ? (Array.isArray(value) ? value.filter(item => typeof item === 'string') : []) : typeof value === 'string' ? value : ''
  }
  return { values, ...(revision ? { revision } : {}) }
}

export async function writeTranslation(env: CloudflareEnv, db: D1Database, target: TranslationTarget, submitted: TranslationValues, revision: string | undefined, userId: string, uiLocale: string): Promise<void> {
  const text = (key: string) => { const value = submitted[key]; return typeof value === 'string' ? value : Array.isArray(value) ? value.join('\n') : '' }
  if (target.resourceType === 'page') {
    const { source, variant, blocks: aligned } = await readPageTranslation(db, target)
    const title = text('title')
    if (!title.trim()) throw new HTTPError({ statusCode: 422, message: 'Add the translated page title before saving.' })
    const blocks = structuredClone(aligned)
    for (const sourceBlock of source.blocks) {
      const block = blocks.find(candidate => tenantPageTranslationSourceBlockId(candidate) === sourceBlock.id)
      if (!block) throw new Error(`The translation for source block ${sourceBlock.id} is unavailable.`)
      for (const field of tenantPageLocalizedTextFields(block)) {
        const value = submitted[pageKey(sourceBlock.id, field.path)]
        if (typeof value === 'string') writeTenantPageLocalizedText(block, field.path, value)
      }
    }
    const data = { id: variant?.id, page_id: source.page_id, locale: target.locale, path: variant?.path ?? source.path, title: title.trim(), summary: text('summary'),
      page_type: source.page_type, recipe: source.recipe || null, ...(variant ? { sort_order: source.sort_order } : {}), blocks, updated_at: variant?.document.updated_at }
    if (variant) await updateTenantPage(db, variant.id, { userId, scope: { organizationId: target.organizationId }, data, env })
    else await createTenantPage(db, { organizationId: target.organizationId, userId, data, env })
    return
  }
  const listed = (field: TranslationField) => field.kind === 'string-list' ? text(field.key).split('\n').map(item => item.trim()).filter(Boolean) : text(field.key).trim()
  if (target.resourceType === 'product') {
    // The resource writer replaces the whole snapshot, so a save carries the translations the screen does not show unchanged.
    const stored = await readStoredProduct(env, db, target)
    const values = Object.fromEntries(['name', 'description', 'marketing_features', 'unit_label', 'details', 'questions'].filter(key => Object.hasOwn(stored, key)).map(key => [key, structuredClone(stored[key])]))
    const details = isRecord(values.details) ? values.details : {}
    for (const field of target.fields) {
      const detail = field.key.startsWith('detail:')
      const key = detail ? field.key.slice('detail:'.length) : field.key
      const holder = detail ? details : values
      const value = listed(field)
      if (present(value)) holder[key] = value
      else if (present(holder[key])) Reflect.deleteProperty(holder, key)
    }
    if (Object.keys(details).length || Object.hasOwn(values, 'details')) values.details = details
    await putLocalizationForAuthoring(env, db, { organizationId: target.organizationId, resourceType: 'product', resourceId: target.resourceId, locale: target.locale, values, userId })
    return
  }
  const current = await readTranslation(env, db, target)
  const stored = await readStoredGeneric(env, db, target)
  const values: Record<string, unknown> = structuredClone(stored)
  for (const field of target.fields) {
    if (field.key.startsWith('content:')) continue
    const next = submitted[field.key]
    const before = current.values[field.key]
    if (JSON.stringify(next ?? '') === JSON.stringify(before ?? '')) continue
    const value = listed(field)
    const path = field.key.split('.')
    let holder = values
    for (const key of path.slice(0, -1)) { if (!isRecord(holder[key])) holder[key] = {}; holder = holder[key] as Record<string, unknown> }
    const last = path[path.length - 1]!
    if (present(value)) holder[last] = value
    else if (target.resourceType === 'content_document' && path.length === 1) holder[last] = null
    else {
      Reflect.deleteProperty(holder, last)
      for (let depth = path.length - 2; depth >= 0; depth -= 1) {
        const parent = path.slice(0, depth).reduce<Record<string, unknown>>((node, part) => node[part] as Record<string, unknown>, values)
        const child = parent[path[depth]!]
        if (isRecord(child) && Object.keys(child).length === 0) Reflect.deleteProperty(parent, path[depth]!)
      }
    }
  }
  await putLocalizationForAuthoring(env, db, { organizationId: target.organizationId, resourceType: target.resourceType, resourceId: target.resourceId, locale: target.locale, values,
    ...translatesBlocks(target) ? { contentBlocks: await writtenArticleBlocks(env, db, target, submitted, uiLocale) } : {}, expectedUpdatedAt: revision, userId })
}

/** An article's sections with the submitted words. Every text the article has needs one in the other language, or its page would show a gap. */
async function writtenArticleBlocks(env: CloudflareEnv, db: DbClient, target: TranslationTarget, submitted: TranslationValues, uiLocale: string) {
  let stored: unknown
  try {
    stored = (await getLocalizationForAuthoring(env, db, target.organizationId, target.resourceType, target.resourceId, target.locale) as Record<string, unknown>).content_blocks
  } catch (cause) {
    if (!notFound(cause)) throw cause
  }
  const { source, blocks } = await readArticleBlocks(db, target, stored)
  source.forEach((original, index) => {
    for (const field of articleTextFields(original, uiLocale)) {
      const value = submitted[articleBlockKey(index, field.path)]
      if (field.value.trim() && !(typeof value === 'string' && value.trim())) throw new HTTPError({ statusCode: 422,
        message: platformText(uiLocale, 'cms.translate_value_1_in_article_section_value_2_before_saving', { value_1: field.label, value_2: index + 1 }) })
      writeTenantPageLocalizedText(blocks[index] as TenantPageBlock, field.path, typeof value === 'string' ? value : '')
    }
  })
  return blocks
}

async function readStoredProduct(env: CloudflareEnv, db: DbClient, target: TranslationTarget): Promise<Record<string, unknown>> {
  try {
    const found = await getLocalizationForAuthoring(env, db, target.organizationId, 'product', target.resourceId, target.locale) as { values?: unknown }
    return isRecord(found.values) ? found.values : {}
  } catch (cause) {
    if (notFound(cause)) return {}
    throw cause
  }
}

/** What a document write replaces: its localized text, with the values the screen does not show kept, explicit nulls included. */
async function readStoredGeneric(env: CloudflareEnv, db: DbClient, target: TranslationTarget): Promise<Record<string, unknown>> {
  let found: Record<string, unknown> = {}
  try {
    found = await getLocalizationForAuthoring(env, db, target.organizationId, target.resourceType, target.resourceId, target.locale) as Record<string, unknown>
  } catch (cause) {
    if (!notFound(cause)) throw cause
    return {}
  }
  if (target.resourceType !== 'content_document') return isRecord(found.values) ? found.values : {}
  return Object.fromEntries(['title', 'summary', ...(found.kind === 'qa' ? [] : ['seo_keywords']), 'metadata'].filter(key => Object.hasOwn(found, key)).map(key => [key, structuredClone(found[key])]))
}
