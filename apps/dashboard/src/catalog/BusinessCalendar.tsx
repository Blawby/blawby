import { ReadFailure } from '../ReadFailure'
import React, { useEffect, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Typography'
import { nightSheetPreview } from '../calendar/data'
import { formatCalendarRange } from '../../../../utils/timezone'
import { addLocalDays, isValidCalendarDate } from '../../../../shared/calendar-date'
import { catalogScreenDocumentSchema, type BusinessCalendarScreen, type CatalogRow, type CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { useMessage, type CatalogInk } from './ink'
import { useLink } from './link'
import { Popover, SearchField, SelectField } from '../FormControls'
import { ArrowLeft, ChevronRight, LayoutGrid, Search } from '../Glyphs'
import { ChevronDown, ChevronLeft, MapPin, SlidersHorizontal } from '../ScreenGlyphs'
import { AnchoredMenu } from '../MenuPopover'
import { Button } from '../agreement/ui'
import { Picture } from '../Picture'
import { ActionButton, EmptyPanel, RoundButton, Steps, toolbarActions } from './Chrome'
import { allHomesVisual } from '../../../../shared/all-homes-layout'
import { RowButton } from './Rows'
import { useBreakpoints } from '../shell/breakpoints'

type Control = BusinessCalendarScreen
type Filter = NonNullable<Control['location_filter']>
type Go = (to: string, replace?: boolean, pendingDocument?: CatalogScreenDocument) => void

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

function HeaderButton({ label, icon: Icon, ink, onPress, expanded, showLabel, testID, to, title }: {
  label: string; icon: string | React.ComponentType<{ size?: number; color?: string }>; ink: CatalogInk; onPress(): void
  expanded?: boolean; showLabel?: boolean; testID?: string; to?: string; title?: boolean
}) {
  const link = useLink()
  return <Pressable testID={testID} accessibilityLabel={label} accessibilityState={{ expanded }}
    {...(to ? link(to, onPress) : { accessibilityRole: 'button' as const, onPress })}
    style={({ hovered }: { hovered?: boolean }) => ({ minHeight: title ? 36 : 44, minWidth: 40, paddingHorizontal: title ? 0 : 8, flexDirection: 'row', flexShrink: showLabel ? 0 : 1, gap: 5,
      alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: expanded || hovered ? ink.muted : undefined })}>
    {showLabel ? <Text numberOfLines={1} style={{ color: ink.text, fontSize: title ? 18 : allHomesVisual.month.fontSize, fontWeight: allHomesVisual.month.fontWeight }}>{label}</Text> : null}
    {typeof Icon === 'string' ? <Picture name={Icon} size={18} color={ink.text} /> : <Icon size={18} color={ink.text} />}
  </Pressable>
}

/** A calendar's scope filters, search, month jump, availability and date selection — everything above its grid. */
export function BusinessCalendarControls({ doc, host, ink, go, saved, selection, route, headless }: {
  doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; go: Go; saved(): Promise<void>
  selection: DateSelection; route?: string; headless: boolean
}) {
  const say = useMessage(undefined, host)
  const control = doc.business_calendar
  const compact = !useBreakpoints().md
  const [text, setText] = useState(control?.search?.value ?? '')
  const [picker, setPicker] = useState<'month' | 'view' | 'filters'>()
  const [searching, setSearching] = useState(false)
  const [year, setYear] = useState(0)
  const monthAnchor = useRef<React.ComponentRef<typeof View>>(null)
  const viewAnchor = useRef<React.ComponentRef<typeof View>>(null)
  const filtersAnchor = useRef<React.ComponentRef<typeof View>>(null)
  const closePicker = () => setPicker(undefined)
  const [appendError, setAppendError] = useState('')
  const [failure, setFailure] = useState('')
  const [saving, setSaving] = useState(false)
  const [appending, setAppending] = useState(false)
  const [extra, setExtra] = useState<CatalogRow[]>([])
  const [appended, setAppended] = useState<CatalogRow | null | undefined>()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const sent = useRef(control?.search?.value ?? '')
  useEffect(() => { setFailure(''); setAppendError(''); setExtra([]); setAppended(undefined); clearTimeout(timer.current) }, [route])
  useEffect(() => { if ((control?.search?.value ?? '') !== sent.current) { sent.current = control?.search?.value ?? ''; setText(sent.current) } }, [control?.search?.value])
  useEffect(() => () => clearTimeout(timer.current), [])
  if (!control) return null
  const filters = [control.location_filter, control.kind_filter, control.assignee_filter]
    .filter((filter): filter is Filter => !!filter && filter.choices.length > (control.day && filter === control.location_filter ? 2 : 1))
  const searchRows = [...doc.rows.filter(row => row.group === 'booking-search'), ...extra]
  const searchIllustration = doc.groups?.find(group => group.id === 'booking-search')?.empty_illustration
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
    closePicker()
    if (action && /^\d{4}-\d{2}$/.test(value) && isValidCalendarDate(`${value}-01`)) go(withValue(action.to, action.input_key, value), true)
  }
  async function loadMore() {
    const action = append
    if (!action?.document || !action.append_group || appending) return
    setAppending(true)
    setAppendError('')
    try {
      const page = catalogScreenDocumentSchema.parse(await host.request(action.document.endpoint))
      const existing = new Set(searchRows.map(row => row.id))
      setExtra(current => [...current, ...page.rows.filter(row => row.group === action.append_group && !existing.has(row.id))])
      setAppended(page.toolbar?.find(row => row.append && row.append_group === action.append_group) ?? null)
    } catch (cause) { setAppendError(say(cause, 'read')) } finally { setAppending(false) }
  }
  async function save(action: { path: string; method: 'PUT'; body: { from: string; to: string; closed: boolean; updated_at: string } }) {
    if (saving) return
    setSaving(true)
    setFailure('')
    try {
      await host.request(action.path, action.method, action.body)
      await saved()
      selection.stop()
    } catch (cause) { setFailure(say(cause)) } finally { setSaving(false) }
  }
  const button = (label: string, onPress: () => void, extra: { disabled?: boolean; solid?: boolean } = {}) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
    disabled={saving || extra.disabled} onPress={onPress} style={{ paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, backgroundColor: saving || extra.disabled ? ink.disabled_fill : extra.solid ? ink.text : ink.card }}>
    <Text style={{ color: saving || extra.disabled ? ink.disabled : extra.solid ? ink.background : ink.text }}>{label}</Text></Pressable>
  const chosen = selection.range
  const picking = control.selection
  const nightPicking = control.night_selection
  const header = control.header
  const searchCards: CatalogScreenDocument = { ...doc, row_style: 'cards' }
  // A query keeps its field open with the query in it, as All Homes does.
  const searchOpen = Boolean(control.search && (searching || text))
  const searchField = control.search ? <SearchField label={control.search.label} value={text} setValue={type} ink={ink} autoFocus={searching}
    close={text ? { label: header?.close_label ?? control.search.label, action: () => type('') } : undefined} /> : null
  const datePicker = control.date_picker
  const filterContents = <>
    {filters.map(filter => <View key={filter.label} style={{ gap: 4, minWidth: 160 }}>
      <Text style={{ color: ink.secondary, fontWeight: '500' as const }}>{filter.label}</Text>
      <SelectField label={filter.label} value={filter.value} choices={filter.choices} pill icon={filter === control.location_filter ? MapPin : undefined} ink={ink}
        setValue={value => { const choice = filter.choices.find(entry => entry.value === value); if (choice) { closePicker(); go(choice.to, true) } }} />
    </View>)}
    {control.home_picker ? button(control.home_picker.label, () => { closePicker(); go(control.home_picker!.to, true) }) : null}
    {control.clear_filters ? button(control.clear_filters.label, () => { closePicker(); go(control.clear_filters!.to, true) }) : null}
  </>
  const steps = doc.toolbar?.filter(item => item.replace) ?? []
  const monthFormat = header && new Intl.DateTimeFormat(header.locale, { month: 'short', timeZone: 'UTC' })
  const yearFormat = header && new Intl.NumberFormat(header.locale, { useGrouping: false })
  const scopeTitle = doc.back_style === 'button' && doc.back_to
  const scopedPhone = Boolean(scopeTitle && compact)
  return <View style={{ gap: 8 }}>
    {appendError && <ReadFailure message={appendError} retry={() => void loadMore()} color={ink.accent} />}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    {header ? <>
      {/* One row at every width: the period keeps its whole label and the header's round buttons sit beside it, as All Homes'. */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: allHomesVisual.headerActions.gap }}>
        {scopeTitle ? <HeaderButton testID="calendar-back" label={doc.back_label!} icon={ArrowLeft} ink={ink} to={scopeTitle} onPress={() => go(scopeTitle)} /> : null}
        <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
          {(scopeTitle || !datePicker) ? <Text accessibilityRole="header" accessibilityLabel={doc.title} numberOfLines={scopedPhone ? 1 : 2}
            style={{ color: scopedPhone ? ink.secondary : ink.text, fontSize: scopedPhone ? 12 : 17, fontWeight: '600' as const }}>{doc.title}</Text> : null}
          {datePicker ? <View ref={monthAnchor} style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
            <HeaderButton label={compact ? header.short_period : header.period} icon={ChevronDown} ink={ink} showLabel title={scopedPhone} expanded={picker === 'month'} testID="calendar-month-picker"
              onPress={() => { setYear(Number(control.month.slice(0, 4))); setPicker('month') }} />
            <Popover anchor={monthAnchor} open={picker === 'month'} close={closePicker} width={304} ink={ink}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <HeaderButton label={header.previous_year} icon={ChevronLeft} ink={ink} onPress={() => setYear(value => Math.max(1, value - 1))} />
                <Text accessibilityLiveRegion="polite" style={{ color: ink.text, fontWeight: '600' as const }}>{yearFormat!.format(year)}</Text>
                <HeaderButton label={header.next_year} icon={ChevronRight} ink={ink} onPress={() => setYear(value => Math.min(9999, value + 1))} />
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                {Array.from({ length: 12 }, (_, index) => {
                  const month = `${String(year).padStart(4, '0')}-${String(index + 1).padStart(2, '0')}`
                  const active = month === control.month
                  return <Pressable key={month} accessibilityRole="button" accessibilityState={{ selected: active }} onPress={() => jump(month)}
                    style={{ width: '33.333%', minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: active ? ink.muted : undefined }}>
                    <Text style={{ color: ink.text }}>{monthFormat!.format(new Date(month + '-01T00:00:00Z'))}</Text>
                  </Pressable>
                })}
              </View>
            </Popover>
          </View> : null}
        </View>
        {!compact && steps.length > 0 ? <Steps items={steps} ink={ink} go={go} /> : null}
        {/* The calendar's actions are the same set in the same order in every view: view, add, settings, search, filters. */}
        {doc.filter_label && doc.filters?.length ? <View ref={viewAnchor}>
          <RoundButton label={doc.filter_label} icon={LayoutGrid} ink={ink} selected={picker === 'view'} onPress={() => setPicker('view')} />
          <AnchoredMenu anchor={viewAnchor} open={picker === 'view'} close={closePicker} ink={ink} testID="calendar-view-menu"
            choices={doc.filters.map(view => ({ id: view.value, label: view.label, icon: view.icon, to: view.value === doc.active_filter ? undefined : view.to }))}
            choose={choice => { closePicker(); const view = doc.filters!.find(entry => entry.value === choice.id); if (view?.to && view.value !== doc.active_filter) go(view.to, true) }} />
        </View> : null}
        {toolbarActions(doc, true).map(item => item.icon && item.to
          ? <RoundButton key={item.id} testID={`catalog-${item.id}`} label={item.label} icon={item.icon} ink={ink} to={item.to} onPress={() => go(item.to!, item.replace)} />
          : <ActionButton key={item.id} item={item} ink={ink} go={go} compact={compact} />)}
        {control.search ? <RoundButton testID="calendar-search" label={control.search.label} icon={Search} ink={ink} selected={searchOpen}
          onPress={() => { if (searchOpen) type(''); setSearching(!searchOpen) }} /> : null}
        {filters.length || control.home_picker ? <View ref={filtersAnchor}>
          <RoundButton label={header.filters_label} icon={SlidersHorizontal} ink={ink} selected={picker === 'filters'} onPress={() => setPicker('filters')} />
          <Popover anchor={filtersAnchor} open={picker === 'filters'} close={closePicker} width={300} ink={ink}>{filterContents}</Popover>
        </View> : null}
        {!compact && (picking || nightPicking) && !selection.selecting ? button((picking ?? nightPicking)!.label, selection.start) : null}
      </View>
      {searchOpen ? <View style={{ maxWidth: 320 }}>{searchField}</View> : null}
      {compact && (steps.length > 0 || picking || nightPicking) ? <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
        <Steps items={steps} ink={ink} go={go} />
        {(picking || nightPicking) && !selection.selecting ? button((picking ?? nightPicking)!.label, selection.start) : null}
      </View> : null}
    </> : <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
      {filterContents}
      {searchField}
      {toolbarActions(doc, headless).map(item => <ActionButton key={item.id} item={item} ink={ink} go={go} compact={compact} />)}
    </View>}
    {selection.selecting && nightPicking ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {button(nightPicking.cancel_label, selection.stop)}
      {button(nightPicking.edit_label, () => chosen && go(withValue(withValue(nightPicking.to, 'from', chosen.from), 'to', addLocalDays(chosen.to, 1)), false,
        nightSheetPreview(nightPicking.sheet, [doc.lead, formatCalendarRange(chosen.from, chosen.to, header!.locale)].filter(Boolean).join(' · '))), { disabled: !chosen, solid: true })}
    </View> : null}
    {control.day && control.location_filter?.choices.length === 2 ? <Text style={{ color: ink.secondary }}>{control.location_filter.choices[1]?.label}</Text> : null}
    {control.location_hint ? <Text style={{ color: ink.secondary }}>{control.location_hint}</Text> : null}
    {control.availability ? <View style={{ padding: 16, gap: 8, borderRadius: doc.presentation.corner_radius, backgroundColor: ink.card }}>
      <Text style={{ color: ink.secondary }}>{control.availability.title}</Text>
      <Text style={{ color: ink.text, fontSize: 18, fontWeight: '500' }}>{control.availability.detail}</Text>
      {control.availability.action ? <View style={{ alignSelf: 'flex-start' }}>
        <Button ink={ink} label={control.availability.action.label} busy={saving} to={control.availability.action.kind === 'route' ? (control.availability.action as { to: string }).to : undefined} onPress={() => {
          const action = control.availability!.action!
          if (action.kind === 'route') go((action as { to: string }).to)
          else void save(action as Parameters<typeof save>[0])
        }} />
      </View> : null}
    </View> : null}
    {selection.selecting && picking ? <SelectionFooter picking={picking} selection={selection} ink={ink} button={button}
      write={(closed: boolean) => chosen && void save({ ...picking, body: { from: chosen.from, to: addLocalDays(chosen.to, 1), closed, updated_at: picking.updated_at } })} /> : null}
    {control.search?.value ? <View testID="calendar-booking-search" style={{ gap: 8 }}>
      {!searchRows.length ? <View accessibilityRole="alert">
        {searchIllustration ? <EmptyPanel title={control.search.empty_label} illustration={new URL(searchIllustration, host.apiBaseUrl).href} ink={ink} />
          : <Text style={{ color: ink.secondary }}>{control.search.empty_label}</Text>}
      </View>
        : searchRows.map(row => <RowButton key={row.id} row={row} doc={searchCards} ink={ink} active={false} busy={false}
          testID={`calendar-booking-result-${row.id.slice('search:'.length)}`} press={result => { if (result.to) go(result.to) }} />)}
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
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{title}</Text>
      <Text style={{ color: ink.secondary, fontSize: 12, lineHeight: 16 }}>{range ? labels.selected_days.replace('{value_1}', count) : labels.start_hint}</Text>
    </View>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {button(labels.cancel, () => selection.stop())}
      {button(range ? labels.open_days.replace('{value_1}', count) : labels.open, () => write(false), { disabled: !range })}
      {button(range ? labels.block_days.replace('{value_1}', count) : labels.block, () => write(true), { disabled: !range, solid: true })}
    </View>
  </View>
}
