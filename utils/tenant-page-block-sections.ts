import { useMemoize } from '@vueuse/core'
import { platformText } from '~/shared/platform-locales'
import { tenantPageBlockRegistry, type TenantPageBlock, type TenantPageBlockType, type TenantPageField } from '~/utils/tenant-page-blocks'

/**
 * Where a block's controls live in the editor chain.
 *
 * Derived from the block's declared fields, so this restates nothing. It was a
 * second hand-written table beside the registry, which is how a block could
 * grow a field that no screen ever showed.
 *
 * It exists because `DESIGN.md` measures a leaf by its controls: a block with
 * one concern is a leaf, and a block with several is a hub whose concerns each
 * sit one level deeper. Which of the two a block is, is a fact about that block
 * type, so it is written down once rather than re-derived by each screen.
 */
export type TenantPageBlockSectionKind = 'leaf' | 'list'

/** The nested arrays a block stores its own records in. */
export type TenantPageBlockCollection = keyof ReturnType<typeof tenantPageRecordNouns>

export interface TenantPageBlockSection {
  /** The route segment, and the key the editors switch on. */
  key: string
  label: string
  icon?: string
  kind: TenantPageBlockSectionKind
  /** Which array a `list` section browses. */
  collection?: TenantPageBlockCollection
  /**
   * Restricts the section to blocks whose stored `source` is one of these. A
   * feature grid drawing its rows from published posts has no manual items to
   * browse, and a calculator has no items at all.
   */
  sources?: readonly string[]
}

const sectionPresentation = useMemoize((locale: string = 'en'): Record<string, { label: string; icon?: string }> => ({
  content: { label: platformText(locale, 'cms_metadata.registry.content_47bd29') },
  copy: { label: platformText(locale, 'cms_metadata.registry.page_copy_section') },
  button: { label: platformText(locale, 'cms.button'), icon: 'i-lucide-mouse-pointer-click' },
  buttons: { label: platformText(locale, 'cms_metadata.registry.buttons_d45258'), icon: 'i-lucide-mouse-pointer-click' },
  settings: { label: platformText(locale, 'cms.settings') },
  items: { label: platformText(locale, 'cms.items'), icon: 'i-lucide-layout-list' },
  steps: { label: platformText(locale, 'cms_metadata.registry.steps_1de3df'), icon: 'i-lucide-list-ordered' },
  tiers: { label: platformText(locale, 'cms_metadata.registry.amounts_eea6a2'), icon: 'i-lucide-hand-heart' },
  headline: { label: platformText(locale, 'cms.headline') },
  pages: { label: platformText(locale, 'cms.pages'), icon: 'i-lucide-files' },
  locations: { label: platformText(locale, 'cms.locations'), icon: 'i-lucide-map-pin' },
  products: { label: platformText(locale, 'site.footer.products'), icon: 'i-lucide-package' },
  materials: { label: platformText(locale, 'cms_metadata.registry.tools_and_supplies_d12e05'), icon: 'i-lucide-wrench' },
  destination: { label: platformText(locale, 'cms_metadata.registry.destination_293d40'), icon: 'i-lucide-navigation' },
  calculator: { label: platformText(locale, 'cms_metadata.registry.calculator_668b80'), icon: 'i-lucide-calculator' },
  image: { label: platformText(locale, 'cms.image'), icon: 'i-lucide-image' },
  icon: { label: platformText(locale, 'cms.icon'), icon: 'i-lucide-shapes' },
  link: { label: platformText(locale, 'cms.link') },
  posts: { label: platformText(locale, 'cms.posts'), icon: 'i-lucide-megaphone' },
  video: { label: platformText(locale, 'cms_metadata.registry.video_d534be'), icon: 'i-lucide-video' },
  search: { label: platformText(locale, 'cms_metadata.registry.search_results_e978b0'), icon: 'i-lucide-search' },
  booking: { label: platformText(locale, 'cms_metadata.registry.booking_948e03'), icon: 'i-lucide-calendar-check' },
}), { getKey: (locale: string = 'en') => locale })

/** How one record of a nested collection is named in its list and its heading. */
export const tenantPageRecordNouns = useMemoize((locale: string = 'en') => ({
  items: { one: platformText(locale, 'cms.item'), add: platformText(locale, 'cms_metadata.registry.add_an_item_d94420') },
  buttons: { one: platformText(locale, 'cms.button'), add: platformText(locale, 'cms_metadata.registry.add_a_button_b1d61a') },
  steps: { one: platformText(locale, 'cms.step'), add: platformText(locale, 'cms_metadata.registry.add_a_step_e45a44') },
  tiers: { one: platformText(locale, 'cms_metadata.registry.tier_cb9e86'), add: platformText(locale, 'cms_metadata.registry.add_a_tier_3190ef') },
  problem_items: { one: platformText(locale, 'cms.item'), add: platformText(locale, 'cms_metadata.registry.add_an_item_d94420') },
  solution_items: { one: platformText(locale, 'cms.item'), add: platformText(locale, 'cms_metadata.registry.add_an_item_d94420') },
}), { getKey: (locale: string = 'en') => locale })

const COLLECTIONS = new Set(Object.keys(tenantPageRecordNouns()))

/**
 * A block's sections are the distinct `section` values its fields declare, in
 * declaration order. They used to be a second hand-written table beside the
 * registry, which is how a block could grow a field the editor never showed.
 */
function blockSections(type: TenantPageBlockType, locale = 'en'): readonly TenantPageBlockSection[] {
  const fields = tenantPageBlockRegistry(locale)[type]?.fields ?? {}
  const sections: TenantPageBlockSection[] = []
  for (const [key, field] of Object.entries(fields)) {
    const sectionKey = field.section ?? 'content'
    const existing = sections.find(section => section.key === sectionKey)
    const isList = field.kind === 'list' && COLLECTIONS.has(key as TenantPageBlockCollection)
    if (existing) {
      // A section browses a collection when any field in it is one.
      if (isList && !existing.collection) {
        existing.kind = 'list'
        existing.collection = key as TenantPageBlockCollection
        existing.label = sectionPresentation(locale)[key]?.label ?? field.label
        existing.icon = sectionPresentation(locale)[key]?.icon
      }
      continue
    }
    sections.push({
      key: isList ? key : sectionKey,
      label: sectionPresentation(locale)[isList ? key : sectionKey]?.label ?? field.label,
      icon: sectionPresentation(locale)[isList ? key : sectionKey]?.icon,
      kind: isList ? 'list' : 'leaf',
      ...(isList ? { collection: key as TenantPageBlockCollection } : {}),
      ...(field.availableWhen?.field === 'source' ? { sources: field.availableWhen.equals } : {}),
    })
  }
  return sections
}

const sectionsByBlockType = useMemoize((locale: string = 'en'): Record<TenantPageBlockType, readonly TenantPageBlockSection[]> => (Object.fromEntries(
  (Object.keys(tenantPageBlockRegistry(locale)) as TenantPageBlockType[]).map(type => [type, blockSections(type, locale)]),
) as Record<TenantPageBlockType, readonly TenantPageBlockSection[]>), { getKey: (locale: string = 'en') => locale })

/** An unset `source` means the block authors its own rows. */
export function tenantPageBlockSource(block: TenantPageBlock): string {
  const value = block.data.source
  return typeof value === 'string' && value.trim() ? value : 'manual'
}

/** The sections this block actually has, given what it currently stores. */
export function tenantPageBlockSections(block: TenantPageBlock, locale = 'en'): readonly TenantPageBlockSection[] {
  const sections = sectionsByBlockType(locale)[block.type] ?? []
  const source = tenantPageBlockSource(block)
  return sections.filter(section => !section.sources || section.sources.includes(source))
}

export function tenantPageBlockLabel(type: string, locale = 'en'): string {
  return tenantPageBlockRegistry(locale)[type as TenantPageBlockType]?.label ?? type
}

/** One concern of a record inside a nested collection. */
export interface TenantPageRecordSection {
  key: string
  label: string
}

const gridItemSections = useMemoize((locale: string = 'en'): readonly TenantPageRecordSection[] => ([
  { key: 'copy', label: platformText(locale, 'cms_metadata.registry.page_copy_section') },
  { key: 'image', label: platformText(locale, 'cms.image') },
  { key: 'link', label: platformText(locale, 'cms.link') },
]), { getKey: (locale: string = 'en') => locale })

const featureItemSections = useMemoize((locale: string = 'en'): readonly TenantPageRecordSection[] => ([
  { key: 'copy', label: platformText(locale, 'cms_metadata.registry.page_copy_section') },
  { key: 'icon', label: platformText(locale, 'cms.icon') },
  { key: 'image', label: platformText(locale, 'cms.image') },
  { key: 'link', label: platformText(locale, 'cms.link') },
]), { getKey: (locale: string = 'en') => locale })

const showcaseItemSections = useMemoize((locale: string = 'en'): readonly TenantPageRecordSection[] => ([
  { key: 'copy', label: platformText(locale, 'cms.statement') },
  { key: 'pictures', label: platformText(locale, 'cms_metadata.registry.pictures_1e6245') },
]), { getKey: (locale: string = 'en') => locale })

const languageItemSections = useMemoize((locale: string = 'en'): readonly TenantPageRecordSection[] => ([
  { key: 'copy', label: platformText(locale, 'cms.language') },
  { key: 'image', label: platformText(locale, 'cms_metadata.registry.picture_9a1c54') },
]), { getKey: (locale: string = 'en') => locale })

const stepItemSections = useMemoize((locale: string = 'en'): readonly TenantPageRecordSection[] => ([
  { key: 'copy', label: platformText(locale, 'cms.step') },
]), { getKey: (locale: string = 'en') => locale })

const personSections = useMemoize((locale: string = 'en'): readonly TenantPageRecordSection[] => ([
  { key: 'name', label: platformText(locale, 'cms.name') },
  { key: 'role', label: platformText(locale, 'cms_metadata.registry.team_person_job_title') },
  { key: 'bio', label: platformText(locale, 'cms.bio') },
  { key: 'photo', label: platformText(locale, 'cms.photo') },
]), { getKey: (locale: string = 'en') => locale })

/**
 * A record with one concern is a leaf and has no sections of its own — a button
 * is a label and where it goes, and asking for those on two screens would be a
 * level that carries nothing. A grid item or a person has several, so it is a
 * hub like anything else that does.
 */
export function tenantPageRecordSections(
  blockType: TenantPageBlockType,
  collection: TenantPageBlockCollection, locale = 'en',
): readonly TenantPageRecordSection[] {
  if (collection !== 'items') return []
  if (blockType === 'faq') return []
  if (blockType === 'team_grid') return personSections(locale)
  if (blockType === 'feature_grid') return featureItemSections(locale)
  if (blockType === 'showcase') return showcaseItemSections(locale)
  if (blockType === 'language_reach') return languageItemSections(locale)
  if (blockType === 'steps') return stepItemSections(locale)
  return gridItemSections(locale)
}

function text(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

/** Names one record in its list, its heading and its control labels. */
export function tenantPageRecordTitle(
  record: Record<string, unknown>,
  blockType: TenantPageBlockType,
  collection: TenantPageBlockCollection,
  index: number, locale = 'en',
): string {
  const fallback = `${tenantPageRecordNouns(locale)[collection].one} ${index + 1}`
  if (collection === 'buttons') return text(record.label) || fallback
  if (collection === 'steps') return text(record.name) || fallback
  if (collection === 'tiers') return text(record.title) || text(record.amount) || fallback
  if (blockType === 'faq') return text(record.title) || text(record.question) || platformText(locale, 'cms_metadata.registry.question_value_1_26e36e', { value_1: index + 1 })
  if (blockType === 'team_grid') {
    return [text(record.first_name), text(record.last_name)].filter(Boolean).join(' ') || fallback
  }
  return text(record.title) || text(record.name) || fallback
}

/**
 * The controls one leaf shows: the fields declaring that section, in
 * declaration order, minus the lists (a list section browses records instead).
 *
 * A section is one concern of the block, and its fields are the controls that
 * answer it.
 */
export function tenantPageBlockFieldsForSection(
  block: TenantPageBlock,
  sectionKey: string, locale = 'en',
): Array<{ key: string; field: TenantPageField }> {
  const fields = tenantPageBlockRegistry(locale)[block.type]?.fields ?? {}
  const source = tenantPageBlockSource(block)
  const entries = Object.entries(fields)
    .filter(([key, field]) => {
      if (field.kind === 'list' && COLLECTIONS.has(key as TenantPageBlockCollection)) return false
      if ((field.section ?? 'content') !== sectionKey) return false
      return !field.availableWhen || field.availableWhen.equals.includes(String(block.data[field.availableWhen.field] ?? source))
    })
    .map(([key, field]) => ({ key, field }))
  return entries
}

export function reorderTenantPageRecords(block: TenantPageBlock, collection: TenantPageBlockCollection, order: readonly number[]) {
  const records = block.data[collection]
  if (!Array.isArray(records) || new Set(order).size !== order.length || order.some(index => !Number.isInteger(index) || index < 0 || index >= records.length)) {
    throw new Error('The section records changed. Reload before editing them.')
  }
  block.data[collection] = order.map(index => records[index])
  if (collection === 'items') block.media = block.media.flatMap(item => {
    const match = /^items\.(\d+)\.([a-z]+)$/.exec(item.slot)
    if (!match) return [item]
    const index = order.indexOf(Number(match[1]))
    return index < 0 ? [] : [{ ...item, slot: `items.${index}.${match[2]}` }]
  })
}
