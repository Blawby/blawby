import { HTTPError } from 'nitro'
import type { CloudflareEnv } from '~/server/utils/auth'
import { createTenantPage, prepareTenantPageTranslation, updateTenantPage, type TenantPageDto } from '~/server/utils/content/pages'
import { getLocalizationForAuthoring, putLocalizationForAuthoring, readDocumentTranslation, writeDocumentTranslation, type DocumentTranslationRead } from '~/server/utils/localization'
import { markdownData, textOpening } from '~/shared/article-blocks'
import { platformText } from '~/shared/platform-locales'
import { executeBatch, type DbClient } from '~/server/db'
import { isRecord } from '~/server/utils/type-guards'
import {
  alignTenantPageTranslationBlocks, createTenantPageTranslationBlocks, readContentFieldValue, tenantPageLocalizedTextFields, tenantPageTranslationSourceBlockId, writeTenantPageLocalizedText, type TenantPageBlock,
} from '~/utils/tenant-page-blocks'

export interface TranslationField { key: string; kind?: 'text' | 'string-list' }
/** What a translation editor shows: each field's text, or its lines for a list. */
export type TranslationValues = Record<string, string | string[]>
export interface TranslationTarget { organizationId: string; resourceType: string; resourceId: string; locale: string; fields: readonly TranslationField[] }

/** A field of a translated section: the source section it translates and its path inside the block. */
export const translationBlockKey = (blockId: string, path: readonly (string | number)[]) => `content:${blockId}:${path.join('.')}`
const present = (value: unknown) => typeof value === 'string' && value.trim() !== '' || Array.isArray(value) && value.length > 0
const notFound = (cause: unknown) => isRecord(cause) && cause.statusCode === 404

async function readPageTranslation(db: DbClient, target: TranslationTarget) {
  const plan = prepareTenantPageTranslation(target.organizationId, target.resourceId, target.locale)
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read a website page and its translation' }), target.organizationId)
}

const pageTranslationBlocks = (source: TenantPageDto, variant: TenantPageDto | null) =>
  variant ? alignTenantPageTranslationBlocks(source.blocks, variant.blocks) : createTenantPageTranslationBlocks(source.blocks)

export function pageTranslationValues({ source, variant }: { source: TenantPageDto; variant: TenantPageDto | null }): { values: TranslationValues } {
  const blocks = pageTranslationBlocks(source, variant)
  const values: TranslationValues = {}
  if (variant) { values.title = variant.title; if (variant.summary) values.summary = variant.summary }
  for (const sourceBlock of source.blocks) {
    const block = blocks.find(candidate => tenantPageTranslationSourceBlockId(candidate) === sourceBlock.id)
    if (!block) throw new Error(`The translation for source block ${sourceBlock.id} is unavailable.`)
    for (const field of tenantPageLocalizedTextFields(block)) values[translationBlockKey(sourceBlock.id, field.path)] = field.value
  }
  return { values }
}

/** What the source has, in the translation's words where it has them: a stored value stands, and a list has the source's items. */
function fitTranslation(source: unknown, stored: unknown): unknown {
  if (stored === undefined || stored === null && typeof source === 'object') return source
  if (Array.isArray(source) && Array.isArray(stored)) return source.map((item, index) => fitTranslation(item, stored[index]))
  if (isRecord(source) && isRecord(stored)) return { ...stored, ...Object.fromEntries(Object.entries(source).map(([key, value]) => [key, fitTranslation(value, stored[key])])) }
  return stored
}

/** An article's sections in another language, in the article's order: the stored section where there is one, else the source section without its words. */
function translatedArticleBlocks({ sourceBlocks, translation }: DocumentTranslationRead) {
  const source = sourceBlocks as unknown as TenantPageBlock[]
  const stored = new Map((translation?.blocks as unknown as TenantPageBlock[] | undefined)?.map(block => [tenantPageTranslationSourceBlockId(block), block]))
  return createTenantPageTranslationBlocks(source).map((blank, index) => {
    const block = stored.get(source[index]!.id)
    if (block && block.type !== blank.type) throw new Error(`Translated block ${block.id} does not match source block ${blank.source_block_id}.`)
    return { source: source[index]!, block: block ? { ...block, data: fitTranslation(blank.data, block.data) as Record<string, unknown> } : blank }
  })
}

/** The texts an article's section has to translate, each called by what it is and how it begins. */
export const articleTranslationFields = (block: TenantPageBlock, uiLocale: string) => tenantPageLocalizedTextFields(block, uiLocale).filter(field => field.value.trim()).map(field => {
  const opening = textOpening(field.value, 40)
  return { path: field.path, source: field.value, key: translationBlockKey(block.id, field.path),
    label: opening ? platformText(uiLocale, 'cms.value_1_dot_value_2', { value_1: field.label, value_2: opening }) : field.label }
})

/** The generic resources' fields are dotted paths into the stored translation; a list is its strings, one to a line. */
const at = (values: unknown, key: string) => key.split('.').reduce<unknown>((value, part) => isRecord(value) ? value[part] : undefined, values)

export async function readTranslation(env: CloudflareEnv, db: DbClient, target: TranslationTarget): Promise<{ values: TranslationValues; revision?: string }> {
  if (target.resourceType === 'page') {
    return pageTranslationValues(await readPageTranslation(db, target))
  }
  if (target.resourceType === 'content_document') {
    return documentTranslationValues(await readDocumentTranslation(db, target.organizationId, target.resourceId, target.locale), target.fields)
  }
  const stored = await readStoredValues(env, db, target)
  if (target.resourceType === 'product') {
    const values: TranslationValues = {}
    const details = isRecord(stored.details) ? stored.details : {}
    for (const [key, value] of Object.entries({ ...stored, ...Object.fromEntries(Object.entries(details).map(([handle, value]) => [`detail:${handle}`, value])) })) {
      if (key !== 'details' && (typeof value === 'string' || Array.isArray(value))) values[key] = value as string | string[]
    }
    return { values }
  }
  return { values: fieldValues(stored, target.fields) }
}

export function documentTranslationValues(read: DocumentTranslationRead, fields: readonly TranslationField[]) {
  const values = fieldValues(read.translation ?? {}, fields)
  if (read.source.kind === 'article') for (const { source, block } of translatedArticleBlocks(read)) for (const field of articleTranslationFields(source, 'en')) {
    const value = readContentFieldValue(block.data, field.path)
    values[field.key] = typeof value === 'string' ? value : ''
  }
  return { values, ...read.translation ? { revision: read.translation.updated_at } : {} }
}

/** The shown fields of a stored translation; an article's sections are read from its blocks. */
function fieldValues(stored: Record<string, unknown>, fields: readonly TranslationField[]): TranslationValues {
  return Object.fromEntries(fields.filter(field => !field.key.startsWith('content:')).map(field => {
    const value = at(stored, field.key)
    return [field.key, field.kind === 'string-list' ? (Array.isArray(value) ? value.filter(item => typeof item === 'string') : []) : typeof value === 'string' ? value : '']
  }))
}

export async function writeTranslation(env: CloudflareEnv, db: D1Database, target: TranslationTarget, submitted: TranslationValues, revision: string | undefined, userId: string, uiLocale: string): Promise<void> {
  const text = (key: string) => { const value = submitted[key]; return typeof value === 'string' ? value : Array.isArray(value) ? value.join('\n') : '' }
  if (target.resourceType === 'page') {
    const { source, variant } = await readPageTranslation(db, target)
    const aligned = pageTranslationBlocks(source, variant)
    const title = text('title')
    if (!title.trim()) throw new HTTPError({ statusCode: 422, message: 'Add the translated page title before saving.' })
    const blocks = structuredClone(aligned)
    for (const sourceBlock of source.blocks) {
      const block = blocks.find(candidate => tenantPageTranslationSourceBlockId(candidate) === sourceBlock.id)
      if (!block) throw new Error(`The translation for source block ${sourceBlock.id} is unavailable.`)
      for (const field of tenantPageLocalizedTextFields(block)) {
        const value = submitted[translationBlockKey(sourceBlock.id, field.path)]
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
    const stored = await readStoredValues(env, db, target)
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
  const read = target.resourceType === 'content_document' ? await readDocumentTranslation(db, target.organizationId, target.resourceId, target.locale) : null
  // What a document write replaces: its localized text, with the values the screen does not show kept, explicit nulls included.
  const stored = !read ? await readStoredValues(env, db, target) : read.translation
    ? { title: read.translation.title, summary: read.translation.summary, ...read.source.kind === 'qa' ? {} : { seo_keywords: read.translation.seo_keywords }, metadata: read.translation.metadata } : {}
  const before = fieldValues(stored, target.fields)
  const values: Record<string, unknown> = structuredClone(stored)
  for (const field of target.fields) {
    if (field.key.startsWith('content:')) continue
    const next = submitted[field.key]
    if (JSON.stringify(next ?? '') === JSON.stringify(before[field.key] ?? '')) continue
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
  if (!read) {
    await putLocalizationForAuthoring(env, db, { organizationId: target.organizationId, resourceType: target.resourceType, resourceId: target.resourceId, locale: target.locale, values, userId })
    return
  }
  const changed = (cause?: unknown) => new HTTPError({ statusCode: 409, message: platformText(uiLocale, 'cms.translation_changed_by_someone_else'), cause })
  if (read.translation && read.translation.updated_at !== revision) throw changed()
  const contentBlocks = read.source.kind === 'article' ? writtenArticleBlocks(read, submitted, uiLocale) : undefined
  try {
    await writeDocumentTranslation(db, read, { organizationId: target.organizationId, values, contentBlocks, expectedUpdatedAt: revision, userId })
  } catch (cause) {
    if (!HTTPError.isError(cause)) throw cause
    if (cause.status === 409) throw changed(cause)
    const code = isRecord(cause.data) ? cause.data.code : undefined
    const words = code === 'CONTENT_BLOCK_LINK_INVALID' ? 'enter_a_valid_link' : code === 'CONTENT_BLOCK_INVALID' ? 'article_section_could_not_be_saved' : undefined
    if (!words) throw cause
    throw new HTTPError({ statusCode: 422, message: platformText(uiLocale, `cms.${words}`), cause })
  }
}

/** An article's sections with the submitted words, all else of each as it was. Every text the article has needs one in the other language, or its page would show a gap. */
function writtenArticleBlocks(read: DocumentTranslationRead, submitted: TranslationValues, uiLocale: string) {
  return translatedArticleBlocks(read).map(({ source, block }) => {
    for (const field of articleTranslationFields(source, uiLocale)) {
      const value = submitted[field.key]
      if (typeof value !== 'string' || !value.trim()) throw new HTTPError({ statusCode: 422, message: platformText(uiLocale, 'cms.translate_value_1_before_saving', { value_1: field.label }), data: { field: field.key } })
      writeTenantPageLocalizedText(block, field.path, value)
      // A translated table is kept as its Markdown source, as the writer's own is.
      if (block.type === 'markdown' && field.path[0] === 'markdown') Object.assign(block.data, markdownData(value, block.data.editor_mode))
    }
    return block
  })
}

async function readStoredValues(env: CloudflareEnv, db: DbClient, target: TranslationTarget): Promise<Record<string, unknown>> {
  try {
    const found = await getLocalizationForAuthoring(env, db, target.organizationId, target.resourceType, target.resourceId, target.locale) as { values?: unknown }
    return isRecord(found.values) ? found.values : {}
  } catch (cause) {
    // A language with no translation yet starts empty.
    if (notFound(cause)) return {}
    throw cause
  }
}
