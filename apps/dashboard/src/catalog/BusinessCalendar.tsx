import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { addLocalDays, isValidCalendarDate } from '../../../../shared/calendar-date'
import { catalogScreenDocumentSchema, type BusinessCalendarScreen, type CatalogRow, type CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'
import { useLink } from './link'
import { SearchField, SelectField, TextField } from '../FormControls'
import { ArrowLeft, MapPin } from '../Glyphs'
import { fontStyle } from '../fonts'
import { ActionButton, toolbarActions } from './Chrome'
import { useBreakpoints } from '../shell/breakpoints'

type Control = BusinessCalendarScreen
type Filter = NonNullable<Control['location_filter']>
type Go = (to: string, replace?: boolean) => void
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The document as the calendar shows it: booking-search rows and the append control belong to the search results, not the grid. */
export function calendarMain(doc: CatalogScreenDocument): CatalogScreenDocument {
  const control = doc.business_calendar
  if (!control) return doc
  return {
    ...doc,
    rows: doc.rows.filter(row => row.group !== 'booking-search'),
    groups: doc.groups?.filter(group => group.id !== 'booking-search'),
    toolbar: doc.toolbar?.filter(row => !row.append),
    empty_title: control.operation || control.search?.value && doc.empty_title === control.search.empty_label ? undefined : doc.empty_title,
  }
}

export interface DateSelection {
  selecting: boolean; from: string; to: string; range: { from: string; to: string } | null
  choose(day: string): void; start(): void; stop(): void
}

/** The days a reader picks to block or open: a first day, then a last. */
export function useDateSelection(reset: unknown): DateSelection {
  const [selecting, setSelecting] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  useEffect(() => { setSelecting(false) }, [reset])
  const range = isValidCalendarDate(from) && (!to || isValidCalendarDate(to)) ? { from: from < (to || from) ? from : to || from, to: from > to ? from : to } : null
  return { selecting, from, to, range,
    choose(day) { if (!from || to) { setFrom(day); setTo('') } else setTo(day) },
    start() { setSelecting(true); setFrom(''); setTo('') }, stop() { setSelecting(false) } }
}

function withValue(destination: string, key: string, value: string) {
  const target = new URL(destination, 'https://calendar.local')
  if (value) target.searchParams.set(key, value)
  else target.searchParams.delete(key)
  return target.pathname + target.search
}

/** Vue's booking search is 221 px at every width. */
const SEARCH_WIDTH = 221

/** A calendar's scope filters, search, month jump, availability and date selection — everything above its grid. */
export function BusinessCalendarControls({ doc, host, ink, go, saved, selection, route, headless }: {
  doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; go: Go; saved(): Promise<void>
  selection: DateSelection; route?: string; headless: boolean
}) {
  const control = doc.business_calendar
  const link = useLink()
  // Below md the actions are their pictures at the end of the search row, so the grid starts as high as Vue's.
  const compact = !useBreakpoints().md
  const [text, setText] = useState(control?.search?.value ?? '')
  const [month, setMonth] = useState(control?.date_picker?.value.slice(0, 7) ?? '')
  useEffect(() => { setMonth(control?.date_picker?.value.slice(0, 7) ?? '') }, [control?.date_picker?.value])
  const [failure, setFailure] = useState('')
  const [saving, setSaving] = useState(false)
  const [appending, setAppending] = useState(false)
  const [extra, setExtra] = useState<CatalogRow[]>([])
  const [appended, setAppended] = useState<CatalogRow | null | undefined>()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const sent = useRef(control?.search?.value ?? '')
  useEffect(() => { setFailure(''); setExtra([]); setAppended(undefined); clearTimeout(timer.current) }, [route])
  useEffect(() => { if ((control?.search?.value ?? '') !== sent.current) { sent.current = control?.search?.value ?? ''; setText(sent.current) } }, [control?.search?.value])
  useEffect(() => () => clearTimeout(timer.current), [])
  if (!control) return null
  const filters = [control.location_filter, control.kind_filter, control.assignee_filter]
    .filter((filter): filter is Filter => !!filter && filter.choices.length > (control.day && filter === control.location_filter ? 2 : 1))
  const searchRows = [...doc.rows.filter(row => row.group === 'booking-search'), ...extra]
  const append = appended === undefined ? doc.toolbar?.find(row => row.append) : appended
  function type(value: string) {
    const action = control!.search
    setText(value)
    if (!action) return
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { sent.current = value.trim(); go(withValue(action.to, action.input_key, value.trim()), true) }, 250)
  }
  function jump(value: string) {
    const action = control!.date_picker
    if (action && /^\d{4}-\d{2}$/.test(value) && isValidCalendarDate(`${value}-01`)) go(withValue(action.to, action.input_key, value), true)
  }
  async function openFound(row: CatalogRow) {
    const anchor = row.query?.calendar_to
    if (anchor && row.to) { go(anchor, true); go(row.to) } else if (row.to) go(row.to)
  }
  async function loadMore() {
    const action = append
    if (!action?.document || !action.append_group || appending) return
    setAppending(true)
    setFailure('')
    try {
      const page = catalogScreenDocumentSchema.parse(await host.request(action.document.endpoint))
      const existing = new Set(searchRows.map(row => row.id))
      setExtra(current => [...current, ...page.rows.filter(row => row.group === action.append_group && !existing.has(row.id))])
      setAppended(page.toolbar?.find(row => row.append && row.append_group === action.append_group) ?? null)
    } catch (cause) { setFailure(message(cause)) } finally { setAppending(false) }
  }
  async function save(action: { path: string; method: 'PUT'; readback: string; location_id: string; body: { from: string; to: string; closed: boolean; updated_at: string } }) {
    if (saving) return
    setSaving(true)
    setFailure('')
    try {
      const days = Array.from({ length: Math.round((Date.parse(action.body.to) - Date.parse(action.body.from)) / 86_400_000) }, (_, index) => addLocalDays(action.body.from, index))
      const valid = (value: unknown): value is { place: { id: string }; days: { date: string; closed: boolean }[] } => {
        if (!isRecord(value) || !isRecord(value.place) || value.place.id !== action.location_id || !Array.isArray(value.days)) return false
        const actual = new Map(value.days.flatMap(day => isRecord(day) && typeof day.date === 'string' ? [[day.date, day] as const] : []))
        return days.every(date => {
          const day = actual.get(date)
          if (!day) return false
          if (action.body.closed) return day.closed === true
          return day.closed === false || (isRecord(day.held) && day.held.kind === 'hours')
        })
      }
      if (!valid(await host.request(action.path, action.method, action.body))) throw new Error('The change could not be verified.')
      const readback = await host.request(action.readback + (action.readback.includes('?') ? '&' : '?') + new URLSearchParams({ from: action.body.from, to: action.body.to }))
      if (!isRecord(readback) || !Array.isArray(readback.places) || !readback.places.some(valid)) throw new Error('The saved dates could not be verified.')
      await saved()
      selection.stop()
    } catch (cause) { setFailure(message(cause)) } finally { setSaving(false) }
  }
  const button = (label: string, onPress: () => void, extra: { disabled?: boolean; solid?: boolean } = {}) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
    disabled={saving || extra.disabled} onPress={onPress} style={{ paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, backgroundColor: saving || extra.disabled ? ink.disabled_fill : extra.solid ? ink.text : ink.card }}>
    <Text style={{ color: saving || extra.disabled ? ink.disabled : extra.solid ? ink.background : ink.text }}>{label}</Text></Pressable>
  const chosen = selection.range
  const picking = control.selection
  return <View style={{ gap: doc.presentation.gap }}>
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
      {/* Back is a labelled button here, beside the filters, as Vue drew it; the pane's header then holds the title and the primary action. */}
      {doc.back_style === 'button' && doc.back_to ? <Pressable testID="calendar-back" accessibilityLabel={doc.back_label ?? doc.back_to} {...link(doc.back_to, () => go(doc.back_to!))}
        style={({ hovered }: { hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 11, borderRadius: 8, borderWidth: 1, borderColor: ink.border, backgroundColor: hovered ? ink.muted : ink.background })}>
        <ArrowLeft size={20} color={ink.text} /><Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 500) }}>{doc.back_label}</Text></Pressable> : null}
      {filters.map(filter => <View key={filter.label} style={{ minWidth: 192 }}>
        <SelectField label={filter.label} value={filter.value} choices={filter.choices} pill icon={filter === control.location_filter ? MapPin : undefined} ink={ink}
          setValue={value => { const choice = filter.choices.find(entry => entry.value === value); if (choice) go(choice.to, true) }} />
      </View>)}
      {control.clear_filters ? button(control.clear_filters.label, () => go(control.clear_filters!.to, true)) : null}
      {/* Below md the actions are their pictures at the end of the search's own row, so they never wrap onto a row of their own. */}
      {compact ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flexGrow: 1, flexBasis: 260 }}>
        {control.search ? <View style={{ width: SEARCH_WIDTH }}><SearchField label={control.search.label} value={text} setValue={type} ink={ink} /></View> : null}
        {toolbarActions(doc, headless).map(item => <ActionButton key={item.id} item={item} ink={ink} go={go} compact />)}
      </View> : <>
        {control.search ? <View style={{ width: SEARCH_WIDTH }}><SearchField label={control.search.label} value={text} setValue={type} ink={ink} /></View> : null}
        {toolbarActions(doc, headless).map(item => <ActionButton key={item.id} item={item} ink={ink} go={go} />)}
      </>}
      {control.date_picker ? <TextField accessibilityLabel={control.date_picker.label} placeholder="YYYY-MM" value={month} onChangeText={value => { setMonth(value); jump(value) }} style={{ minWidth: 120 }} ink={ink} /> : null}
      {picking && !selection.selecting ? button(picking.label, () => selection.start()) : null}
    </View>
    {control.day && control.location_filter?.choices.length === 2 ? <Text style={{ color: ink.secondary }}>{control.location_filter.choices[1]?.label}</Text> : null}
    {control.location_hint ? <Text style={{ color: ink.secondary }}>{control.location_hint}</Text> : null}
    {control.availability ? <View style={{ padding: 16, gap: 8, borderRadius: doc.presentation.corner_radius, backgroundColor: ink.card }}>
      <Text style={{ color: ink.secondary }}>{control.availability.title}</Text>
      <Text style={{ color: ink.text, fontSize: 18, fontWeight: '500' }}>{control.availability.detail}</Text>
      {control.availability.action?.kind === 'route' ? <Pressable {...link((control.availability.action as { to: string }).to, () => go((control.availability!.action as { to: string }).to))}
        style={{ alignSelf: 'flex-start', padding: 12, borderRadius: 8, backgroundColor: ink.background }}><Text style={{ color: ink.text }}>{control.availability.action.label}</Text></Pressable>
        : control.availability.action?.kind === 'submit' ? <Pressable accessibilityRole="button" disabled={saving} onPress={() => save(control.availability!.action as Parameters<typeof save>[0])}
          style={{ alignSelf: 'flex-start', padding: 12, borderRadius: 8, backgroundColor: ink.background }}>
          {saving ? <ActivityIndicator /> : <Text style={{ color: ink.text }}>{control.availability.action.label}</Text>}</Pressable> : null}
    </View> : null}
    {selection.selecting && picking ? <SelectionFooter picking={picking} selection={selection} ink={ink} button={button}
      write={(closed: boolean) => chosen && void save({ ...picking, body: { from: chosen.from, to: addLocalDays(chosen.to, 1), closed, updated_at: picking.updated_at } })} /> : null}
    {control.search?.value ? <View testID="calendar-booking-search" style={{ gap: 8 }}>
      {!searchRows.length ? <Text accessibilityRole="alert" style={{ color: ink.secondary }}>{control.search.empty_label}</Text>
        : searchRows.map(row => <Pressable key={row.id} testID={`calendar-booking-result-${row.id.slice('search:'.length)}`} accessibilityLabel={row.label} {...link(row.to, () => void openFound(row))}
          style={{ padding: 12, borderBottomWidth: 1, borderBottomColor: ink.border }}>
          <Text style={{ color: ink.text, fontWeight: '500' }} numberOfLines={1}>{row.label}</Text>
          {row.summary ? <Text style={{ color: ink.secondary, fontSize: 12 }} numberOfLines={1}>{row.summary}</Text> : null}
        </Pressable>)}
      {append ? button(append.label, () => void loadMore(), { disabled: appending }) : null}
    </View> : null}
  </View>
}

/** Vue's selection footer: the chosen days in words with how many, and Cancel, Open and Block naming the count once days are chosen. */
function SelectionFooter({ picking, selection, ink, button, write }: {
  picking: NonNullable<BusinessCalendarScreen['selection']>; selection: DateSelection; ink: CatalogInk
  button(label: string, onPress: () => void, extra?: { disabled?: boolean; solid?: boolean }): React.ReactNode; write(closed: boolean): void
}) {
  const { labels } = picking
  const range = selection.range
  const day = new Intl.DateTimeFormat(picking.locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const length = range ? Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1 : 0
  const count = length === 1 ? labels.one_day : labels.days.replace('{value_1}', String(length))
  const from = range && day.format(Date.parse(range.from))
  const title = !range ? labels.choose_start : !selection.to ? labels.choose_end.replace('{value_1}', from!) : length === 1 ? from! : `${from} – ${day.format(Date.parse(range.to))}`
  return <View testID="calendar-selection" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
    <View style={{ flexShrink: 1, minWidth: 0 }}>
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', 500) }}>{title}</Text>
      <Text style={{ color: ink.secondary, fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', 400) }}>{range ? labels.selected_days.replace('{value_1}', count) : labels.start_hint}</Text>
    </View>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {button(labels.cancel, () => selection.stop())}
      {button(range ? labels.open_days.replace('{value_1}', count) : labels.open, () => write(false), { disabled: !range })}
      {button(range ? labels.block_days.replace('{value_1}', count) : labels.block, () => write(true), { disabled: !range, solid: true })}
    </View>
  </View>
}
