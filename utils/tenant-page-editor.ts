import { platformText } from '~/shared/platform-locales'
import {
  tenantPageBlockRegistry,
  type TenantPageBlock,
  type TenantPageBlockType,
} from './tenant-page-blocks'

type EditorData = Record<string, unknown>

/**
 * A new block's starting data, derived from what its fields declare.
 *
 * This was a hand-written switch over every type — a fourth copy of the field
 * list, which is how `location_grid` came to seed a `source` key the registry
 * never declared.
 */
export function createTenantPageEditorData(type: TenantPageBlockType): EditorData {
  const fields = tenantPageBlockRegistry()[type]?.fields ?? {}
  const data: EditorData = {}
  for (const [key, field] of Object.entries(fields)) {
    // A block's own column and its media placements are not its data.
    if (field.store === 'level' || field.kind === 'media' || field.kind === 'calculator') continue
    if (field.kind === 'list') data[key] = []
    else if (field.kind === 'reference') data[key] = key.endsWith('_ids') ? [] : ''
    // A number is stored as one; its default is declared as text like every other.
    else if (field.default !== undefined) data[key] = field.kind === 'number' ? Number(field.default) : field.default
    // An enum without a default, or an optional record such as a button, is unset until chosen.
    else if (field.kind === 'enum' || field.kind === 'record') continue
    else data[key] = ''
  }
  return data
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function tenantPageBlockSummary(block: TenantPageBlock, locale = 'en'): string {
  const data = block.data
  const summary = [data.title, data.text, data.eyebrow, data.markdown, data.description]
    .find(value => text(value))
  if (summary) return text(summary).slice(0, 120)
  return tenantPageBlockRegistry(locale)[block.type]?.label ?? platformText(locale, 'cms.block')
}
