import React, { useState } from 'react'
import { Image, Pressable, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { optionCombinations, TooManyVariants, variantTitle, type ProductOption } from '../../../../shared/goods'
import { DEFAULT_SITE_PALETTE, STARTER_PALETTES } from '../../../../shared/site-palette'
import type { CatalogInk } from './ink'
import { TextField, ToggleRow } from '../FormControls'
import { ColorField } from '../ColorField'

interface OptionDraft { name: string; values: string; swatches: Record<string, string[]> }
interface Row { key: string; id: string | null; option_values: string[]; title: string; price: string; price_id: string | null; opened_price: string; sku: string; available: string; media_asset_id: string | null }
const HEX = /^#[0-9a-f]{6}$/i
const SWATCH_CHOICES = [DEFAULT_SITE_PALETTE.light.ground, DEFAULT_SITE_PALETTE.dark.ground,
  ...STARTER_PALETTES.flatMap(({ palette }) => [palette.light.action, palette.light.accent])]
const valuesOf = (option: OptionDraft) => [...new Set(option.values.split(',').map(value => value.trim()).filter(Boolean))]
const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '')

/** A typed major amount as whole minor units, or null when it is not an amount with at most `digits` decimals. */
function minor(text: string, digits: number): number | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match || (match[2]?.length ?? 0) > digits) return null
  const amount = Number(match[1] + (match[2] ?? '').padEnd(digits, '0'))
  return Number.isSafeInteger(amount) ? amount : null
}

/**
 * Shopify's options and variants for a physical item: up to three options multiply into variants, each with its photo, price, SKU and stock at one
 * location. The value is the whole product save, so the product and its stock are written together; it stays empty until something is edited.
 */
export function OptionsControl({ field, setValue, disabled, ink }: { field: CatalogField; setValue(next: string): void; disabled: boolean; ink: CatalogInk }) {
  const control = field.goods_options!
  const l = control.labels
  const saved = (values: string[], stockLocation: string | null): Row => {
    const variant = control.variants.find(entry => JSON.stringify(entry.option_values) === JSON.stringify(values)) ?? (values.length === 0 ? control.variants[0] : undefined)
    const level = variant ? control.levels.find(entry => entry.variant_id === variant.id && entry.location_id === stockLocation) : undefined
    return { key: JSON.stringify(values), id: variant?.id ?? null, option_values: values, title: values.length ? variantTitle(values) : variant?.name ?? '', price: variant?.price ?? '', price_id: variant?.price_id ?? null, opened_price: variant?.price ?? '',
      sku: variant?.sku ?? '', available: level ? String(level.available) : '0', media_asset_id: variant?.media_asset_id ?? null }
  }
  const opened = { tracked: control.variants.some(variant => variant.inventory_tracked), madeToOrder: control.variants.some(variant => variant.inventory_policy === 'continue') }
  const linked = control.locations
  const [options, setOptions] = useState<OptionDraft[]>(() => control.options.map(option => ({ name: option.name, values: option.values.join(', '), swatches: structuredClone(option.swatches ?? {}) })))
  const [tracked, setTracked] = useState(opened.tracked)
  const [madeToOrder, setMadeToOrder] = useState(opened.madeToOrder)
  const [stockLocation, setStockLocation] = useState<string | null>(linked[0]?.id ?? null)
  const [rows, setRows] = useState<Row[]>(() => {
    const parsed = control.options.filter(option => option.name && option.values.length)
    return (parsed.length ? optionCombinations(parsed) : [[]]).map(values => saved(values, linked[0]?.id ?? null))
  })
  const [problem, setProblem] = useState('')
  const [defect, setDefect] = useState<{ cause: unknown }>()
  if (defect) throw defect.cause

  const parse = (drafts: OptionDraft[]): ProductOption[] => drafts.map(option => {
    const values = valuesOf(option)
    const swatches = Object.fromEntries(Object.entries(option.swatches).filter(([value]) => values.includes(value)))
    return { name: option.name.trim(), values, ...(Object.keys(swatches).length ? { swatches } : {}) }
  }).filter(option => option.name && option.values.length)

  function emit(next: { options: OptionDraft[]; rows: Row[]; tracked: boolean; madeToOrder: boolean; stockLocation: string | null }) {
    const parsed = parse(next.options)
    const fail = (text: string) => { setProblem(text); setValue('invalid') }
    for (const row of next.rows) {
      if (row.price.trim() ? minor(row.price.trim(), control.minor_digits) === null : saved(row.option_values, next.stockLocation).price) return fail(l.valid_price!)
      if (next.tracked && (!/^-?\d+$/u.test(row.available.trim()) || Number(row.available) < -100000 || Number(row.available) > 1000000)) return fail(l.valid_stock!)
    }
    for (const option of next.options) for (const [value, colors] of Object.entries(option.swatches)) if (valuesOf(option).includes(value) && !colors.every(color => HEX.test(color))) return fail(l.valid_colour!)
    const switched = next.tracked !== opened.tracked || next.madeToOrder !== opened.madeToOrder
    const variants = next.rows.map((row, index) => {
      const before = row.id ? control.variants.find(variant => variant.id === row.id) : undefined
      const amount = row.price.trim() && row.price.trim() !== row.opened_price ? minor(row.price.trim(), control.minor_digits) : null
      const prices = amount === null ? [] : row.price_id ? [{ id: row.price_id, unit_amount: amount }] : [{ unit_amount: amount, currency: control.currency, location_id: null }]
      return { ...(row.id ? { id: row.id } : {}), name: row.title, sku: row.sku.trim() || null, sort_order: index, option_values: row.option_values, media_asset_id: row.media_asset_id, prices, prices_mode: 'merge',
        ...(before && !switched ? { inventory_tracked: before.inventory_tracked, inventory_policy: before.inventory_policy } : { inventory_tracked: next.tracked, inventory_policy: next.tracked && next.madeToOrder ? 'continue' : 'deny' }) }
    })
    // Only counts the owner changed are written: an order taken since the screen opened keeps its effect on the others.
    const changed = next.tracked && next.stockLocation ? next.rows.filter(row => row.available.trim() !== saved(row.option_values, next.stockLocation).available).map(row => ({ option_values: row.option_values, available: Number(row.available.trim()) })) : []
    setProblem('')
    setValue(JSON.stringify({ options: parsed, variants, variants_mode: 'replace', ...(changed.length ? { stock: { location_id: next.stockLocation, levels: changed } } : {}) }))
  }
  function update(patch: Partial<{ options: OptionDraft[]; rows: Row[]; tracked: boolean; madeToOrder: boolean; stockLocation: string | null }>) {
    const next = { options, rows, tracked, madeToOrder, stockLocation, ...patch }
    if (patch.options) {
      // The variant list follows the options: a combination keeps what was typed for it, a new one starts from what is saved.
      try {
        const combinations = optionCombinations(parse(patch.options))
        const typed = new Map(rows.map(row => [row.key, row]))
        next.rows = (combinations.length ? combinations : [[]]).map(values => typed.get(JSON.stringify(values)) ?? saved(values, next.stockLocation))
      } catch (cause) {
        if (!(cause instanceof TooManyVariants)) { setDefect({ cause }); return }
        setOptions(patch.options)
        setProblem(l.too_many_variants!)
        setValue('invalid')
        return
      }
    }
    if (patch.stockLocation !== undefined) next.rows = next.rows.map(row => ({ ...row, available: saved(row.option_values, patch.stockLocation!).available }))
    setOptions(next.options); setRows(next.rows); setTracked(next.tracked); setMadeToOrder(next.madeToOrder); setStockLocation(next.stockLocation)
    emit(next)
  }
  const setOption = (index: number, patch: Partial<OptionDraft>) => update({ options: options.map((option, at) => at === index ? { ...option, ...patch } : option) })
  const setRow = (key: string, patch: Partial<Row>) => update({ rows: rows.map(row => row.key === key ? { ...row, ...patch } : row) })
  const swatch = (option: OptionDraft, index: number, value: string, position: 0 | 1, color: string) => {
    const current = option.swatches[value] ?? []
    setOption(index, { swatches: { ...option.swatches, [value]: (position === 0 ? [color, ...current.slice(1)] : [current[0] ?? color, color]).filter(Boolean) } })
  }
  const dot = (colors: string[] | undefined) => <View style={{ width: 28, height: 28, borderRadius: 14, overflow: 'hidden', flexDirection: 'row', borderWidth: 1, borderColor: ink.border }}>
    {(colors ?? []).filter(color => HEX.test(color)).map((color, at) => <View key={at} style={{ flex: 1, backgroundColor: color }} />)}</View>
  const chip = (label: string, on: boolean, onPress: () => void, key?: string) => <Pressable key={key ?? label} accessibilityRole="radio" aria-checked={on} disabled={disabled} onPress={onPress}
    style={{ paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: on ? ink.text : ink.border }}><Text style={{ color: ink.text }}>{label}</Text></Pressable>
  return <View style={{ gap: 16 }}>
    <View style={{ gap: 12 }}>
      {options.map((option, index) => <View key={index} style={{ gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: ink.border }}>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <TextField accessibilityLabel={fill(l.option_name!, { value_1: String(index + 1) })} editable={!disabled} maxLength={50} placeholder={l.name_placeholder} value={option.name} onChangeText={name => setOption(index, { name })} style={{ flex: 1 }} ink={ink} />
          <Pressable accessibilityRole="button" accessibilityLabel={fill(l.remove!, { value_1: option.name || l.option! })} disabled={disabled} onPress={() => update({ options: options.filter((_, at) => at !== index) })}><Text style={{ color: ink.text }}>✕</Text></Pressable>
        </View>
        <TextField accessibilityLabel={fill(l.values_of!, { value_1: option.name || l.option! })} editable={!disabled} placeholder={l.values_placeholder} value={option.values} onChangeText={values => setOption(index, { values })} ink={ink} />
        <Text style={{ color: ink.secondary }}>{l.separate_values}</Text>
        {valuesOf(option).length ? <View style={{ gap: 8 }}>
          <Text style={{ color: ink.secondary }}>{l.swatches_note}</Text>
          {valuesOf(option).map(value => <View key={value} style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              {dot(option.swatches[value])}
              <Text style={{ color: ink.text, flex: 1 }} numberOfLines={1}>{value}</Text>
              {option.swatches[value] ? <Pressable accessibilityRole="button" accessibilityLabel={fill(l.remove_swatch!, { value_1: value })} disabled={disabled} onPress={() => setOption(index, { swatches: Object.fromEntries(Object.entries(option.swatches).filter(([key]) => key !== value)) })}><Text style={{ color: ink.text }}>✕</Text></Pressable> : null}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <ColorField label={fill(l.swatch_color_of!, { value_1: value })} disabled={disabled} choices={SWATCH_CHOICES}
                value={option.swatches[value]?.[0] ?? ''} setValue={color => swatch(option, index, value, 0, color)} ink={ink} />
              <ColorField label={fill(l.swatch_second_color_of!, { value_1: value })} disabled={disabled} choices={SWATCH_CHOICES}
                value={option.swatches[value]?.[1] ?? ''} setValue={color => swatch(option, index, value, 1, color)} ink={ink} />
            </View>
          </View>)}
        </View> : null}
      </View>)}
      {options.length < 3 ? <Pressable accessibilityRole="button" disabled={disabled} onPress={() => update({ options: [...options, { name: '', values: '', swatches: {} }] })} style={{ alignSelf: 'flex-start' }}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{l.add_option}</Text></Pressable> : null}
    </View>
    <View style={{ gap: 8 }}>
      <Text style={{ color: ink.text, fontWeight: '600' }}>{l.variants}</Text>
      {tracked && linked.length > 1 ? <View accessibilityRole="radiogroup" accessibilityLabel={l.stock_at} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {linked.map(location => chip(location.title, location.id === stockLocation, () => update({ stockLocation: location.id }), location.id))}</View>
        : tracked && linked.length ? <Text style={{ color: ink.secondary }}>{fill(l.stock_at_one!, { value_1: linked[0]!.title })}</Text> : null}
      {rows.map(row => <View key={row.key} style={{ gap: 8, paddingVertical: 8, borderTopWidth: 1, borderTopColor: ink.border }}>
        <Text style={{ color: ink.text, fontWeight: '500' }}>{row.title}</Text>
        {control.photos.length ? <View accessibilityRole="radiogroup" accessibilityLabel={fill(l.variant_photo!, { value_1: row.title })} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {chip(l.no_photo!, row.media_asset_id === null, () => setRow(row.key, { media_asset_id: null }), 'none')}
          {control.photos.map(photo => <Pressable key={photo.id} accessibilityRole="radio" accessibilityLabel={photo.label} aria-checked={row.media_asset_id === photo.id} disabled={disabled} onPress={() => setRow(row.key, { media_asset_id: photo.id })}
            style={{ borderRadius: 8, borderWidth: 2, borderColor: row.media_asset_id === photo.id ? ink.text : ink.border, overflow: 'hidden' }}>
            {photo.url ? <Image source={{ uri: photo.url }} accessibilityLabel={photo.label} style={{ width: 48, height: 48 }} /> : <Text style={{ color: ink.text, padding: 12 }}>{photo.label}</Text>}</Pressable>)}
        </View> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <TextField accessibilityLabel={fill(l.variant_price!, { value_1: row.title })} editable={!disabled} inputMode="decimal" placeholder={fill(l.price!, { value_1: control.currency })} value={row.price} onChangeText={price => setRow(row.key, { price })} style={{ minWidth: 110 }} ink={ink} />
          <TextField accessibilityLabel={fill(l.variant_sku!, { value_1: row.title })} editable={!disabled} placeholder={l.sku} value={row.sku} onChangeText={sku => setRow(row.key, { sku })} style={{ minWidth: 110 }} ink={ink} />
          {tracked && stockLocation ? <TextField accessibilityLabel={fill(l.variant_stock!, { value_1: row.title })} editable={!disabled} inputMode="numeric" placeholder={l.in_stock} value={row.available} onChangeText={available => setRow(row.key, { available })} style={{ minWidth: 110 }} ink={ink} /> : null}
        </View>
      </View>)}
      {tracked && !linked.length ? <Text style={{ color: ink.secondary }}>{l.offer_at_location}</Text> : null}
    </View>
    <View style={{ gap: 12 }}>
      {[{ label: l.track_stock!, hint: l.track_stock_hint!, value: tracked, set: (on: boolean) => update({ tracked: on }) },
        ...(tracked ? [{ label: l.made_to_order!, hint: l.made_to_order_hint!, value: madeToOrder, set: (on: boolean) => update({ madeToOrder: on }) }] : [])].map((entry, index, all) => <ToggleRow key={entry.label} label={entry.label} hint={entry.hint} value={entry.value} setValue={entry.set} disabled={disabled} last={index === all.length - 1} ink={ink} />)}
    </View>
    {!!problem && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{problem}</Text>}
  </View>
}
