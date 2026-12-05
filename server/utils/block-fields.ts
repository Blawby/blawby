import { platformText } from '~/shared/platform-locales'
import { tenantPageBlockRegistry, type TenantPageField } from '~/utils/tenant-page-blocks'
import type { CatalogField } from '~/shared/catalog-screen'

export interface EditorBlock {
  id?: string
  type: string
  level?: number | null
  data: Record<string, unknown>
  media?: Array<{ asset_id: string; slot: string; public_url?: string | null; thumbnail_url?: string | null; kind?: string | null }>
}

/** The registry's fields for one block as form fields. Each key is the block's path inside the request's `content_blocks`, so a form of blocks is sent as the list. */
export function blockFields(locale: string, block: EditorBlock, prefix: string, number: number, upload: NonNullable<CatalogField['upload']>, platform: boolean): CatalogField[] {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const definition = tenantPageBlockRegistry(locale)[block.type as keyof ReturnType<typeof tenantPageBlockRegistry>]
  if (!definition) throw new Error(`Block type ${block.type} is not registered.`)
  const label = (field: TenantPageField) => field.label === definition.label ? `${definition.label} ${number}` : `${definition.label} ${number}: ${field.label}`
  const key = (name: string) => `${prefix}.data.${name}`
  return Object.entries(definition.fields).map(([name, field]): CatalogField => {
    const optional = !field.required
    const visible = field.availableWhen ? { visible_when: [{ field: key(field.availableWhen.field), values: [...field.availableWhen.equals] }] } : {}
    const hint = field.description
    if (field.kind === 'media') {
      const media = (block.media ?? []).filter(item => item.slot === field.slot)
      return { key: `${prefix}.media`, label: label(field), kind: 'photos', value: '', optional: true, values: media.map(item => item.asset_id), upload, max_items: field.slot === 'gallery' ? undefined : 1,
        entry: { key: 'asset_id', first: { slot: field.slot! }, rest: { slot: field.slot! } },
        display_urls: Object.fromEntries(media.flatMap(item => { const url = item.thumbnail_url ?? item.public_url; return url ? [[item.asset_id, url]] : [] })), ...(hint ? { hint } : {}) }
    }
    if (field.store === 'level') return { key: `${prefix}.level`, label: label(field), kind: 'number', value: String(block.level ?? field.default ?? ''), min: 1, max: 6 }
    if (field.kind === 'text' || field.kind === 'markdown') {
      return { key: key(name), label: label(field), kind: field.multiline || field.kind === 'markdown' ? 'textarea' : 'text', value: String(block.data[name] ?? ''), optional, trim: true, ...(hint ? { hint } : {}), ...visible }
    }
    if (field.kind === 'url') return { key: key(name), label: label(field), kind: 'url', value: String(block.data[name] ?? ''), optional, trim: true, omit_empty: true, ...(hint ? { hint } : {}), ...visible }
    if (field.kind === 'enum') {
      return { key: key(name), label: label(field), kind: 'select', value: String(block.data[name] ?? field.default ?? ''), optional, omit_empty: true,
        choices: (field.options ?? []).filter(option => platform || !option.platformOnly).map(option => ({ value: option.value, label: option.label })), ...(hint ? { hint } : {}), ...visible }
    }
    if (field.kind === 'list' && !field.of) {
      return { key: key(name), label: label(field), kind: 'tags', value: '', values: Array.isArray(block.data[name]) ? block.data[name] as string[] : [], optional, ...visible }
    }
    if (field.kind === 'list') {
      const columns = Object.entries(field.of!).map(([column, columnField]) => {
        if (columnField.kind !== 'text' && columnField.kind !== 'markdown' && columnField.kind !== 'url') throw new Error(`${block.type}.${name}.${column} cannot be edited as a record column.`)
        return { key: column, label: columnField.label, kind: 'text' as const, optional: !columnField.required }
      })
      return { key: key(name), label: label(field), kind: 'records', value: JSON.stringify(Array.isArray(block.data[name]) ? block.data[name] : []), optional,
        records: { item_label: `${field.label} {value_1}`, remove_label: t('remove_value_1', { value_1: '{value_1}' }), add_label: t('add_value_1', { value_1: field.label }), columns }, ...visible }
    }
    throw new Error(`${block.type}.${name} (${field.kind}) cannot be edited in a form.`)
  })
}
