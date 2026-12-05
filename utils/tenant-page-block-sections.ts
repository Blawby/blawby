import { useMemoize } from '@vueuse/core'
import { platformText } from '~/shared/platform-locales'
import { tenantPageBlockRegistry, type TenantPageBlock, type TenantPageBlockType } from '~/utils/tenant-page-blocks'

/** The lists a section holds records in, and what one record and adding one are called. */
export const tenantPageRecordNouns = useMemoize((locale: string = 'en') => ({
  items: { one: platformText(locale, 'cms.item'), add: platformText(locale, 'cms_metadata.registry.add_an_item_d94420') },
  buttons: { one: platformText(locale, 'cms.button'), add: platformText(locale, 'cms_metadata.registry.add_a_button_b1d61a') },
  steps: { one: platformText(locale, 'cms.step'), add: platformText(locale, 'cms_metadata.registry.add_a_step_e45a44') },
  tiers: { one: platformText(locale, 'cms_metadata.registry.tier_cb9e86'), add: platformText(locale, 'cms_metadata.registry.add_a_tier_3190ef') },
  problem_items: { one: platformText(locale, 'cms.item'), add: platformText(locale, 'cms_metadata.registry.add_an_item_d94420') },
  solution_items: { one: platformText(locale, 'cms.item'), add: platformText(locale, 'cms_metadata.registry.add_an_item_d94420') },
}), { getKey: (locale: string = 'en') => locale })

export type TenantPageBlockCollection = keyof ReturnType<typeof tenantPageRecordNouns>

export function tenantPageBlockLabel(type: string, locale = 'en'): string {
  return tenantPageBlockRegistry(locale)[type as TenantPageBlockType]?.label ?? type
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
