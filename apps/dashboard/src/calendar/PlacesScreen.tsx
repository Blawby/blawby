import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMessage } from '../catalog/ink'
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, View, useColorScheme, useWindowDimensions } from 'react-native'
import { Text } from '../Typography'
import type { DashboardHost } from '../host'
import { ChevronRight } from '../Glyphs'
import { ChevronLeft, ChevronsLeft, ChevronsRight } from '../ScreenGlyphs'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { placesCalendarWindowSchema } from '../../../../shared/home-calendar-viewport'
import { addLocalDays } from '../../../../shared/calendar-date'
import { dateTimeFormat } from '../../../../utils/timezone'
import { ReadFailure } from '../ReadFailure'
import { EmptyPanel } from '../catalog/Chrome'
import { inkOf } from '../ink'

type Places = NonNullable<Extract<NonNullable<NonNullable<CatalogScreenDocument['business_calendar']>['operation']>, { kind: 'inventory' }>['places']>
type Selected = { rows: string[]; start: string; end: string }
type KeyEvent = Parameters<NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>>[0]
type Position = { row: string; date: string }
const cellId = (row: string, date: string) => `place-${row}-${date}`
/** `endpoint` is the places window the calendar document names; `config` is that document's places block, so the grid reads only its window. */
type Props = { host: DashboardHost; endpoint: string; config: Places; colorScheme?: 'light' | 'dark' }

export function PlacesScreen({ host, endpoint, config, colorScheme }: Props) {
  const say = useMessage(undefined, host)
  const scheme = useColorScheme()
  // The week and month steps share a phone's header with Today; the month jumps join them where there is room, as Vue's did.
  const wide = useWindowDimensions().width >= 640
  const [state, setState] = useState<{ path: string; window: ReturnType<typeof placesCalendarWindowSchema.parse> }>()
  const [failure, setFailure] = useState<{ path: string; message: string }>()
  const [attempt, setAttempt] = useState(0)
  const [selected, select] = useState<Selected | null>(null)
  const [anchor, setAnchor] = useState<{ row: string; date: string } | null>(null)
  const retry = useCallback(() => setAttempt(value => value + 1), [])
  // Shift+arrow grows a range from where it started; a drag does the same with the pointer, and the click that ends it is not a tap.
  const keyAnchor = useRef<Position | undefined>(undefined)
  const dragStart = useRef<Position | null>(null)
  const dragged = useRef(false)
  useEffect(() => host.subscribeRefresh(retry), [host, retry])
  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const window = placesCalendarWindowSchema.parse(await host.request(endpoint, 'GET', undefined, controller.signal))
        if (!controller.signal.aborted) { select(null); setAnchor(null); keyAnchor.current = undefined; dragStart.current = null; setState({ path: endpoint, window }); setFailure(undefined) }
      } catch (cause) {
        if (!controller.signal.aborted) setFailure({ path: endpoint, message: say(cause, 'document') })
      }
    })()
    return () => controller.abort()
  }, [host, endpoint, attempt, say])
  const current = state?.path === endpoint ? state : undefined
  const colors = inkOf(config.presentation.theme, (colorScheme ?? scheme) === 'dark' ? 'dark' : 'light')
  const format = useMemo(() => {
    const at = (options: Intl.DateTimeFormatOptions) => dateTimeFormat(config.locale, { ...options, calendar: 'gregory', timeZone: 'UTC' })
    const day = at({ month: 'short', day: 'numeric' }), year = at({ month: 'short', day: 'numeric', year: 'numeric' }), weekday = at({ weekday: 'short' }), month = at({ month: 'short' })
    const date = (key: string) => new Date(`${key}T00:00:00Z`)
    return { day: (key: string) => day.format(date(key)), year: (key: string) => year.format(date(key)), weekday: (key: string) => weekday.format(date(key)), month: (key: string) => month.format(date(key)) }
  }, [config.locale])
  const dates = useMemo(() => current && 'window' in current ? Array.from({ length: Math.max(0, Math.round((Date.parse(current.window.to) - Date.parse(current.window.from)) / 86_400_000)) }, (_, index) => addLocalDays(current.window.from, index)) : [], [current])
  const error = failure?.path === endpoint && failure.message ? <ReadFailure message={failure.message} retry={retry} color={colors.text} label={config.labels.retry} /> : null
  if (!current) return <View style={styles.notice}>{error ?? <ActivityIndicator />}</View>
  const { labels, step, edit_to: editTo, presentation } = config
  // Today in the business's time zone is the date its Today step opens on.
  const today = new URL(step.today, 'https://blawby.invalid').searchParams.get('from')
  const stepButton = (label: string, to: string, Glyph: typeof ChevronLeft) => <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => go(to)} style={styles.step}><Glyph size={20} color={colors.text} /></Pressable>
  const placeLink = (place: { kind: string; id: string }) => `${step.today.split('?')[0]}?${new URLSearchParams(place.kind === 'location' ? { location_id: place.id } : { product_id: place.id })}`
  const dayLink = (place: { kind: string; id: string }, date: string) => placeLink(place).replace('?', `/${date}?`)
  const go = (to: string, replace = true) => void host.openRoute({ to, presentation: 'page', replace })
  const rows = current.window.places.map(entry => ({ id: `${entry.place.kind}:${entry.place.id}`, ...entry }))
  const selectRange = (start: Position, target: Position) => {
    const first = rows.findIndex(entry => entry.id === start.row)
    const last = rows.findIndex(entry => entry.id === target.row)
    if (first < 0 || last < 0) return false
    const [from, to] = start.date <= target.date ? [start.date, target.date] : [target.date, start.date]
    select({ rows: rows.slice(Math.min(first, last), Math.max(first, last) + 1).map(entry => entry.id), start: from, end: to })
    return true
  }
  const drag = (phase: 'start' | 'extend', row: string, date: string) => {
    if (phase === 'start') { dragged.current = false; dragStart.current = { row, date }; return }
    const start = dragStart.current
    if (!start || (start.row === row && start.date === date)) return
    if (selectRange(start, { row, date })) { dragged.current = true; keyAnchor.current = undefined; setAnchor(null) }
  }
  const keyDown = (event: KeyEvent, row: string, date: string) => {
    const { key, shiftKey } = event.nativeEvent
    if (!shiftKey || key === 'Escape' || key === 'Tab') keyAnchor.current = undefined
    if (key === 'Escape') { select(null); setAnchor(null); dragStart.current = null; return }
    const direction = ({ ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] } as Record<string, [number, number]>)[key]
    if (!direction) return
    event.preventDefault()
    const target = { row: rows[Math.max(0, Math.min(rows.length - 1, rows.findIndex(entry => entry.id === row) + direction[0]))]!.id,
      date: dates[Math.max(0, Math.min(dates.length - 1, dates.indexOf(date) + direction[1]))]! }
    if (shiftKey) {
      const start = keyAnchor.current ?? { row, date }
      if (selectRange(start, target)) { keyAnchor.current = start; setAnchor(null) }
    }
    requestAnimationFrame(() => globalThis.document?.getElementById(cellId(target.row, target.date))?.focus({ preventScroll: false }))
  }
  const choose = (row: string, date: string) => {
    keyAnchor.current = undefined
    if (dragged.current) { dragged.current = false; return }
    const from = anchor ? rows.findIndex(entry => entry.id === anchor.row) : -1
    const here = rows.findIndex(entry => entry.id === row)
    if (anchor && from >= 0 && selected && selected.rows.length === 1 && selected.start === selected.end && !(anchor.row === row && anchor.date === date)) {
      const [top, bottom] = from <= here ? [from, here] : [here, from]
      const [start, end] = anchor.date <= date ? [anchor.date, date] : [date, anchor.date]
      select({ rows: rows.slice(top, bottom + 1).map(entry => entry.id), start, end })
      setAnchor(null)
      return
    }
    setAnchor({ row, date })
    select({ rows: [row], start: date, end: date })
  }
  const selectionLabel = ({ rows: chosen, start, end }: Selected) => {
    const count = Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1
    const scope = chosen.length === 1 ? rows.find(entry => entry.id === chosen[0])?.place.name ?? '' : labels.selected.replace('{value_1}', String(chosen.length))
    return [start === end ? format.day(start) : `${format.day(start)} – ${format.day(end)}`, scope, count === 1 ? labels.one_day : labels.days.replace('{value_1}', String(count))].join(' · ')
  }
  const inSelection = (row: string, date: string) => Boolean(selected?.rows.includes(row) && date >= selected.start && date <= selected.end)
  const cell = (row: (typeof rows)[number], day: (typeof row.days)[number]) => {
    const text = day.held?.kind === 'hours' || day.held?.kind === 'inactive' ? day.held.text || labels.closed : day.closed ? labels.blocked : day.free ? labels.free.replace('{value_1}', String(day.free)).replace(/^[\s·]+/, '') : ''
    const marked = inSelection(row.id, day.date)
    return <Pressable key={day.date} accessibilityRole="button" nativeID={cellId(row.id, day.date)} testID={cellId(row.id, day.date)} aria-selected={marked}
      {...(Platform.OS === 'web' ? {
        onKeyDown: (event: KeyEvent) => keyDown(event, row.id, day.date),
        onPointerDown: ({ nativeEvent }: { nativeEvent: { pointerType: string; button: number } }) => { if (nativeEvent.pointerType === 'mouse' && nativeEvent.button === 0) drag('start', row.id, day.date) },
        onPointerUp: () => { dragStart.current = null },
        onPointerCancel: () => { dragStart.current = null },
        onPointerEnter: ({ nativeEvent }: { nativeEvent: { pointerType: string; buttons: number } }) => { if (nativeEvent.pointerType === 'mouse' && nativeEvent.buttons === 1) drag('extend', row.id, day.date) },
      } : {})}
      accessibilityLabel={`${row.place.name} · ${format.year(day.date)} · ${day.held ? day.held.text : day.closed ? labels.blocked : text}`}
      onPress={() => choose(row.id, day.date)}
      style={[styles.cell, { width: presentation.day_column_width, minHeight: presentation.row_height, borderColor: colors.border, backgroundColor: marked ? colors.accent : day.closed || day.held ? colors.card : day.date === today ? colors.today_fill : colors.background }]}>
      <Text style={{ color: marked ? colors.background : day.closed || day.held ? colors.secondary : colors.text, fontSize: 12, textDecorationLine: day.closed && !day.held ? 'line-through' : 'none' }}>{text}</Text>
      {/* What is booked opens that day at this place, as Vue's bar did. */}
      {day.booked > 0 && <Pressable accessibilityRole="link" {...(Platform.OS === 'web' ? { href: dayLink(row.place, day.date) } : {})} onPress={() => go(dayLink(row.place, day.date), false)}>
        <Text style={{ color: marked ? colors.background : colors.accent, fontSize: 11, textDecorationLine: 'underline' }}>{labels.booked.replace('{value_1}', String(day.booked))}</Text></Pressable>}
    </Pressable>
  }
  return <View style={[styles.screen, { backgroundColor: colors.background }]}>
    {error}
    <View style={styles.header}>
      <Text accessibilityRole="header" numberOfLines={1} style={{ color: colors.text, fontWeight: '600', fontSize: 16, flex: 1 }}>{format.day(dates[0]!)} – {wide ? format.year(dates.at(-1)!) : format.day(dates.at(-1)!)}</Text>
      {wide ? stepButton(labels.previous_month, step.previous_month, ChevronsLeft) : null}
      {stepButton(labels.previous, step.previous, ChevronLeft)}
      <Pressable accessibilityRole="button" onPress={() => go(step.today)} style={[styles.step, { paddingHorizontal: 16 }]}><Text style={{ color: colors.text, fontWeight: '500' }}>{labels.today}</Text></Pressable>
      {stepButton(labels.next, step.next, ChevronRight)}
      {wide ? stepButton(labels.next_month, step.next_month, ChevronsRight) : null}
    </View>
    {rows.length === 0 ? <View style={styles.notice}><EmptyPanel title={labels.empty} illustration={labels.empty_image} ink={colors} /></View> : <ScrollView testID="places-grid" accessibilityLabel={labels.grid} style={styles.grid}>
      <ScrollView horizontal>
        <View>
          <View style={styles.row}>
            <View style={{ width: presentation.home_column_width, height: presentation.day_header_height }} />
            {dates.map(date => <View key={date} style={{ width: presentation.day_column_width, height: presentation.day_header_height, alignItems: 'center', justifyContent: 'center', backgroundColor: date === today ? colors.today_fill : undefined }}>
              <Text style={{ color: colors.secondary, fontSize: 12 }}>{date.endsWith('-01') || date === dates[0] ? format.month(date) : format.weekday(date)}</Text>
              <Text style={{ color: date === today ? colors.accent : colors.text, fontSize: 12, fontWeight: '600' }}>{Number(date.slice(-2))}</Text></View>)}
          </View>
          {rows.map(row => <View key={row.id} style={styles.row}>
            <Pressable accessibilityRole="link" accessibilityLabel={row.place.name} {...(Platform.OS === 'web' ? { href: placeLink(row.place), onKeyDown: (event: KeyEvent) => { if (event.nativeEvent.key === 'Enter') go(placeLink(row.place), false) } } : {})} style={[styles.name, { width: presentation.home_column_width, borderColor: colors.border, backgroundColor: colors.background }]}
              onPress={() => go(placeLink(row.place), false)}>
              <Text numberOfLines={1} style={{ color: colors.text, fontWeight: '500' }}>{row.place.name}</Text>
              <Text numberOfLines={1} style={{ color: colors.secondary, fontSize: 12 }}>{row.place.detail}</Text>
            </Pressable>
            {row.days.map(day => cell(row, day))}
          </View>)}
        </View>
      </ScrollView>
    </ScrollView>}
    {selected && <View style={[styles.toolbar, { borderColor: colors.border }]}>
      <Text numberOfLines={1} style={{ color: colors.text, flex: 1 }}>{selectionLabel(selected)}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={labels.edit} onPress={() => go(`${editTo}?${new URLSearchParams({ places: selected.rows.join(','), from: selected.start, to: addLocalDays(selected.end, 1) })}`, false)}>
        <Text style={{ color: colors.accent }}>{labels.edit}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={labels.cancel} onPress={() => { select(null); setAnchor(null); keyAnchor.current = undefined }}><Text style={{ color: colors.text }}>{labels.cancel}</Text></Pressable>
    </View>}
  </View>
}

const styles = StyleSheet.create({
  screen: { flex: 1, minHeight: 0, minWidth: 0 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 8, paddingVertical: 8 },
  grid: { flex: 1, minHeight: 0 },
  row: { flexDirection: 'row' },
  name: { justifyContent: 'center', paddingHorizontal: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderRightWidth: StyleSheet.hairlineWidth, position: 'sticky' as never, left: 0, zIndex: 1 },
  cell: { justifyContent: 'flex-end', paddingHorizontal: 6, paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderRightWidth: StyleSheet.hairlineWidth },
  step: { minWidth: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 8, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
  notice: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
})
