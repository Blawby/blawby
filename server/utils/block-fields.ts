import { platformText } from '~/shared/platform-locales'
import { pricingCalculatorColumns, pricingCalculatorConfig, pricingCalculatorRows } from '~/utils/pricing-calculator'
import { tenantPageBlockRegistry, type TenantPageField } from '~/utils/tenant-page-blocks'
import { tenantFeatureIcon, tenantFeatureIconChoices } from '~/shared/tenant-feature-icons'
import { SPLIT_BLOCK_TYPES, type CatalogField, type SplitBlockType } from '~/shared/catalog-screen'
import { hasMcpToolReference } from '~/server/utils/mcp-documentation'
import { videoClock } from '~/shared/youtube-video'

/** What a reference field may point at: each kind's choices, as `{ value, label }`. */
export type BlockReferences = Record<'page' | 'product' | 'collection' | 'location', Array<{ value: string; label: string }>>

export interface BlockFieldOptions {
  /** The business's today, YYYY-MM-DD in its timezone: where a video's upload date picker opens. */
  today: string
  references?: BlockReferences
  /** A list of records is edited a record at a time on its own screen, so it is not a field here. */
  recordScreens?: boolean
  /** Where a text block sits in the request's `list`: the text after the cursor moves to `rest`, saved after it, and the block chosen there is made on the screen `to` names. */
  split?: { list: string; index: number; to(type: SplitBlockType): string; rest: Record<string, unknown> }
  sectionChoices?: (type: SplitBlockType) => string
  /** The block is the whole form: its fields are grouped under the headings of what they change, the words first and how they are laid out last. */
  grouped?: boolean
}

/** The heading over each group of a section's fields, by the registry's `section`. A group without one joins the group before it. */
const GROUP_HEADINGS: Record<string, string> = {
  headline: 'cms.headline', copy: 'cms_metadata.registry.page_copy_section', content: 'cms_metadata.registry.content_47bd29', image: 'cms.image',
  featured: 'cms_metadata.registry.product_image_1d9518', video: 'cms_metadata.registry.video_d534be', button: 'cms.button', second_button: 'cms.second_button',
  buttons: 'cms_metadata.registry.buttons_d45258', materials: 'cms_metadata.registry.tools_and_supplies_d12e05', calculator: 'cms_metadata.registry.calculator_668b80',
  link: 'cms.link', icon: 'cms.icon', search: 'cms_metadata.registry.search_results_e978b0', settings: 'cms.settings',
}
/** How a section looks and how search engines read it come after what it says. */
const LAST_GROUPS = ['settings', 'search']
/** A section written as an article is: its headline and the line under it on the page itself, unframed, before the fields of how it is shown. */
const WRITTEN: Partial<Record<string, Record<string, 'heading' | 'lead'>>> = { hero: { title: 'heading', subtitle: 'lead' } }


/** The words of a rich text field's controls. */
export function richTextLabels(locale: string) {
  const t = (key: string) => platformText(locale, `cms.${key}`)
  return { bold: t('bold'), italic: t('italic'), link: t('link'), link_url: t('link_address'), remove_link: t('remove_link'), apply: t('apply'), heading_2: t('heading_2'), heading_3: t('heading_3'),
    quote: t('quote'), bulleted_list: t('bulleted_list'), numbered_list: t('numbered_list'), divider: t('divider'), insert: t('formatting'),
    unavailable: t('editor_unavailable'), split_failed: t('block_not_placed') }
}

export interface EditorBlock {
  id?: string
  type: string
  level?: number | null
  data: Record<string, unknown>
  media?: Array<{ asset_id: string; slot: string; sort_order?: number; public_url?: string | null; thumbnail_url?: string | null; kind?: string | null }>
}

/** The registry's fields for one block as form fields. Each key is the block's path inside the request's `content_blocks`, so a form of blocks is sent as the list. */
/** A field that held nothing is left out of the request while it is empty; one that held a value is sent, so clearing it clears it. */
const omitWhenUnset = (stored: unknown) => stored === undefined || stored === null || stored === '' ? { omit_empty: true as const } : {}

/** A block as a request carries it: the asset and slot of each picture, and none of the slots the form being sent fills itself. */
export function requestBlock(block: EditorBlock, own: (slot: string) => boolean = () => false): EditorBlock {
  return { ...block, media: (block.media ?? []).filter(item => !own(item.slot)).map(item => ({ asset_id: item.asset_id, slot: item.slot, ...(item.sort_order === undefined ? {} : { sort_order: item.sort_order }) })) }
}

/** The slots a block's own form fills: its top-level media fields it draws, so a picture in a field it does not draw is sent back as it was. */
export function blockMediaSlots(locale: string, type: string, platform: boolean): Set<string> {
  const definition = tenantPageBlockRegistry(locale)[type as keyof ReturnType<typeof tenantPageBlockRegistry>]
  return new Set(Object.values(definition?.fields ?? {}).flatMap(field => field.kind === 'media' && field.slot && (platform || !field.platformOnly) ? [field.slot] : []))
}

export function blockFields(locale: string, block: EditorBlock, prefix: string, upload: NonNullable<CatalogField['upload']>, platform: boolean, options: BlockFieldOptions): CatalogField[] {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const definition = tenantPageBlockRegistry(locale)[block.type as keyof ReturnType<typeof tenantPageBlockRegistry>]
  if (!definition) throw new Error(`Block type ${block.type} is not registered.`)
  const key = (name: string) => `${prefix}.data.${name}`
  const written = options.grouped ? WRITTEN[block.type] ?? {} : {}
  let previous = 'content'
  const groups = Object.entries(definition.fields).map(([name, field]) => {
    previous = field.section === 'image_display' ? 'settings' : field.section ?? previous
    return { group: written[name] ? 'written' : previous, fields: control(name, field) }
  })
  if (!options.grouped) return groups.flatMap(entry => entry.fields)
  // The written words lead; each other group sits where its first field is declared; the layout and search groups go last.
  const order = [...new Set(groups.filter(entry => entry.fields.length).map(entry => entry.group))]
  const ordered = [...order.filter(group => group === 'written'), ...order.filter(group => group !== 'written' && !LAST_GROUPS.includes(group)), ...LAST_GROUPS.filter(group => order.includes(group))]
  const headed = ordered.filter(group => GROUP_HEADINGS[group])
  return ordered.flatMap(group => groups.filter(entry => entry.group === group).flatMap(entry => entry.fields)
    .map((field, at) => at === 0 && headed.length >= 2 && GROUP_HEADINGS[group] ? { ...field, section_heading: platformText(locale, GROUP_HEADINGS[group]!) } : field))

  function control(name: string, field: TenantPageField): CatalogField[] {
    if (field.platformOnly && !platform) return []
    const optional = !field.required
    const visible = field.availableWhen ? { visible_when: [{ field: key(field.availableWhen.field), values: [...field.availableWhen.equals] }] } : {}
    const hint = field.description
    const canvas = written[name]
    if (canvas && field.kind === 'text') {
      return [{ key: key(name), label: field.label, placeholder: field.label, kind: canvas === 'lead' ? 'textarea' : 'text', canvas, value: String(block.data[name] ?? ''), optional, trim: true, ...omitWhenUnset(block.data[name]), ...visible }]
    }
    if (field.kind === 'media') {
      const media = (block.media ?? []).filter(item => item.slot === field.slot)
      return [{ key: `${prefix}.media:${field.slot}`, label: field.label, kind: 'photos', value: '', optional: true, values: media.map(item => item.asset_id), upload: field.slot === 'gallery' ? upload : { ...upload, replace_label: t('change_photo') },
        library_video_label: field.accept === 'any' ? tenantPageBlockRegistry(locale).video.label : undefined, max_items: field.slot === 'gallery' ? undefined : 1,
        entry: { key: 'asset_id', first: { slot: field.slot! }, rest: { slot: field.slot! }, into: `${prefix}.media` },
        display_urls: Object.fromEntries(media.flatMap(item => { const url = item.thumbnail_url ?? item.public_url; return url ? [[item.asset_id, url]] : [] })), ...(hint ? { hint } : {}) }]
    }
    // A heading's level is its size, chosen from the sizes a page draws.
    if (field.store === 'level') return [{ key: `${prefix}.level`, label: t('heading_size'), kind: 'select', numeric: true, value: String(block.level ?? field.default ?? ''),
      choices: (field.options ?? []).map(option => ({ value: option.value, label: t('heading_value_1', { value_1: option.value }) })) }]
    // Text is written formatted. How it was last edited is the editor's own record, not something the writer chooses.
    if (block.type === 'markdown' && name === 'editor_mode') return []
    // The documentation's tool reference is a directive, not prose: it is kept as its source.
    if (field.kind === 'markdown' && hasMcpToolReference([block])) {
      return [{ key: key(name), label: field.label, kind: 'textarea', value: String(block.data[name] ?? ''), optional, ...(hint ? { hint } : {}), ...visible }]
    }
    if (field.kind === 'markdown') {
      const split = options.split && block.type === 'markdown' ? options.split : undefined
      const registry = tenantPageBlockRegistry(locale)
      return [{ key: key(name), label: field.label, kind: 'rich_text', value: String(block.data[name] ?? ''), optional, placeholder: t('start_writing'), ...(hint ? { hint } : {}), ...visible,
        rich_text: { labels: richTextLabels(locale), ...split ? { split_insert: { list: split.list, index: split.index, rest: split.rest, rest_key: `data.${name}`,
          choices: SPLIT_BLOCK_TYPES.map(type => ({ value: type, label: registry[type].label, to: split.to(type) })) } } : {}, ...options.sectionChoices && block.type === 'markdown' ? { section_choices: SPLIT_BLOCK_TYPES.map(type => ({ value: type, label: registry[type].label, to: options.sectionChoices!(type) })) } : {} } }]
    }
    // A video's date is a day on the calendar and its length is written as a clock, whatever form each was stored in. Their descriptions name the stored formats for assistants, not the host.
    if (name === 'upload_date') {
      return [{ key: key(name), label: field.label, kind: 'date', value: String(block.data[name] ?? '').trim().slice(0, 10), keep_stored: true, optional, today: options.today, ...omitWhenUnset(block.data[name]), hint: t('authoring_add_the_upload_date_so_search_engines_can_show_this_video'), ...visible }]
    }
    if (name === 'duration') {
      return [{ key: key(name), label: field.label, kind: 'text', value: videoClock(block.data[name]), placeholder: '12:30', optional, trim: true, ...omitWhenUnset(block.data[name]), ...visible }]
    }
    if (field.kind === 'text') {
      return [{ key: key(name), label: field.label, kind: field.multiline ? 'textarea' : 'text', value: String(block.data[name] ?? ''), optional, trim: true, ...omitWhenUnset(block.data[name]), ...(hint ? { hint } : {}), ...visible }]
    }
    if (field.kind === 'url') {
      const video = name === 'video_url' || block.type === 'video' && name === 'url'
      return [{ key: key(name), label: field.label, kind: 'url', value: String(block.data[name] ?? ''), optional, trim: true,
        ...(video ? { video_url: true as const } : { allow_internal_path: true as const }), invalid_label: t(video ? 'enter_a_valid_video_link' : 'enter_a_valid_site_link'),
        ...omitWhenUnset(block.data[name]), ...(hint ? { hint } : {}), ...visible }]
    }
    if (field.kind === 'enum') {
      return [{ key: key(name), label: field.label, kind: 'select', value: String(block.data[name] ?? field.default ?? ''), placeholder: t('not_set'), optional, ...omitWhenUnset(block.data[name]),
        choices: (field.options ?? []).filter(option => platform || !option.platformOnly).map(option => ({ value: option.value, label: option.label })), ...(hint ? { hint } : {}), ...visible }]
    }
    if (field.kind === 'number') {
      return [{ key: key(name), label: field.label, kind: 'number', value: String(block.data[name] ?? field.default ?? ''), optional, min: field.min, max: field.max, ...(hint ? { hint } : {}), ...visible }]
    }
    if (field.kind === 'reference') {
      const choices = options.references?.[field.reference!]
      if (!choices) throw new Error(`${block.type}.${name} points at ${field.reference}, which this form was not given.`)
      if (name.endsWith('_ids')) {
        return [{ key: key(name), label: field.label, kind: 'tags', value: '', values: Array.isArray(block.data[name]) ? block.data[name] as string[] : [], choices, optional, ...visible }]
      }
      return [{ key: key(name), label: field.label, kind: 'select', value: String(block.data[name] ?? ''), optional: true,
        choices: [{ value: '', label: field.reference === 'location' ? t('all_locations') : t('none') }, ...choices], ...(hint ? { hint } : {}), ...visible }]
    }
    if (field.kind === 'record') {
      return Object.entries(field.of!).map(([column, columnField]): CatalogField => {
        const value = block.data[name]
        const current = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[column] : ''
        return { key: `${key(name)}.${column}`, label: columnField.label, kind: columnField.kind === 'url' ? 'url' : 'text', value: String(current ?? ''), optional: true, trim: true, ...(columnField.kind === 'url' ? { ...omitWhenUnset(current), allow_internal_path: true as const, invalid_label: t('enter_a_valid_site_link') } : {}), ...visible }
      })
    }
    if (field.kind === 'calculator') {
      const config = pricingCalculatorConfig(block.data[name])
      const columns = pricingCalculatorColumns(locale).map((title, at) => ({ key: String(at), label: title, kind: at === 0 ? 'integer' as const : 'text' as const, optional: false }))
      const rows = pricingCalculatorRows(config).map(row => Object.fromEntries(columns.map((column, at) => [column.key, String(row[at] ?? '')])))
      return [
        { key: `${key(name)}.note`, label: t('note'), kind: 'text', value: String(config.note ?? ''), optional: true, trim: true, ...visible },
        { key: `${key(name)}${config.table ? '.table' : ''}.rows`, label: field.label, kind: 'records', value: JSON.stringify(rows), optional: true,
          records: { item_label: `${t('household_size')} {value_1}`, remove_label: t('remove_calculator_row'), add_label: t('add_row'), columns, as_arrays: true }, ...visible },
      ]
    }
    if (field.kind === 'list' && !field.of) {
      return [{ key: key(name), label: field.label, kind: 'tags', value: '', values: Array.isArray(block.data[name]) ? block.data[name] as string[] : [], optional, ...visible }]
    }
    if (field.kind === 'list' && options.recordScreens) return []
    if (field.kind === 'list') {
      const columns = Object.entries(field.of!).map(([column, columnField]) => {
        if (columnField.kind !== 'text' && columnField.kind !== 'markdown' && columnField.kind !== 'url') throw new Error(`${block.type}.${name}.${column} cannot be edited as a record column.`)
        return { key: column, label: columnField.label, kind: 'text' as const, optional: !columnField.required }
      })
      return [{ key: key(name), label: field.label, kind: 'records', value: JSON.stringify(Array.isArray(block.data[name]) ? block.data[name] : []), optional,
        records: { item_label: `${field.label} {value_1}`, remove_label: t('remove_value_1', { value_1: '{value_1}' }), add_label: t('add_value_1', { value_1: field.label }), columns }, ...visible }]
    }
    throw new Error(`${block.type}.${name} (${field.kind}) cannot be edited in a form.`)
  }
}

/** One record of a list: its own columns as form fields, and its pictures as the block's placements at `<collection>.<index>.<slot>`. */
export function recordFields(locale: string, block: EditorBlock, collection: string, index: number, prefix: string, upload: NonNullable<CatalogField['upload']>): CatalogField[] {
  const definition = tenantPageBlockRegistry(locale)[block.type as keyof ReturnType<typeof tenantPageBlockRegistry>]
  const columns = definition?.fields[collection]?.of
  if (!columns) throw new Error(`Block type ${block.type} has no ${collection} records.`)
  const records = block.data[collection]
  const record = (Array.isArray(records) ? records[index] : undefined) as Record<string, unknown> | undefined ?? {}
  return Object.entries(columns).flatMap(([name, column]): CatalogField[] => {
    const key = `${prefix}.data.${collection}.${index}.${name}`
    const optional = !column.required
    if (column.kind === 'media') {
      const slot = `${collection}.${index}.${column.slot}`
      const media = (block.media ?? []).filter(item => item.slot === slot)
      return [{ key: `${prefix}.media:${slot}`, label: column.label, kind: 'photos', value: '', optional: true, values: media.map(item => item.asset_id), upload: { ...upload, replace_label: platformText(locale, 'cms.change_photo') }, max_items: 1,
        entry: { key: 'asset_id', first: { slot }, rest: { slot }, into: `${prefix}.media` },
        display_urls: Object.fromEntries(media.flatMap(item => { const url = item.thumbnail_url ?? item.public_url; return url ? [[item.asset_id, url]] : [] })) }]
    }
    if (column.kind === 'enum') {
      if (!column.options?.length) return []
      return [{ key, label: column.label, kind: 'select', value: String(record[name] ?? ''), placeholder: platformText(locale, 'cms.not_set'), optional, ...omitWhenUnset(record[name]), choices: column.options.map(option => ({ value: option.value, label: option.label })) }]
    }
    if (column.kind === 'url') return [{ key, label: column.label, kind: 'url', value: String(record[name] ?? ''), optional, trim: true, allow_internal_path: true, invalid_label: platformText(locale, 'cms.enter_a_valid_site_link'), ...omitWhenUnset(record[name]) }]
    if (name === 'icon' && column.kind === 'text') {
      const saved = String(record[name] ?? '')
      return [{ key, label: column.label, kind: 'select', value: tenantFeatureIcon(saved) ? saved : '', optional: true, ...omitWhenUnset(saved),
        choices: [{ value: '', label: platformText(locale, 'cms.none') }, ...tenantFeatureIconChoices(locale)] }]
    }
    if (column.kind === 'text' || column.kind === 'markdown') {
      return [{ key, label: column.label, kind: column.multiline || column.kind === 'markdown' ? 'textarea' : 'text', value: String(record[name] ?? ''), optional, trim: true, hint: column.description }]
    }
    throw new Error(`${block.type}.${collection}.${name} (${column.kind}) cannot be edited in a form.`)
  })
}
