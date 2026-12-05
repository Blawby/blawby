import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme } from 'react-native'
import { z } from 'zod'
import type { DashboardHost } from '../host'
import { ChevronLeft, ChevronRight } from '../Glyphs'
import { calendarPresentationSchema } from '../../../../shared/dashboard-presentation'
import { placesCalendarWindowSchema } from '../../../../shared/home-calendar-viewport'
import { addLocalDays } from '../../../../shared/calendar-date'

const labelsSchema = z.object({
  previous: z.string(), next: z.string(), today: z.string(), blocked: z.string(), closed: z.string(), free: z.string(), booked: z.string(), edit: z.string(), cancel: z.string(),
  loading: z.string(), empty: z.string(), retry: z.string(), load_error: z.string(), grid: z.string(),
})
// The Calendar document names the places window to read; its places block carries the grid's words, routes and look.
const screenSchema = z.object({
  business_calendar: z.object({ operation: z.object({ kind: z.literal('inventory'), mode: z.literal('places'), endpoint: z.string(), places: z.object({
    labels: labelsSchema, step: z.object({ previous: z.string(), next: z.string(), today: z.string() }), edit_to: z.string(), presentation: calendarPresentationSchema,
  }) }) }),
})
type Selected = { rows: string[]; start: string; end: string }
type KeyEvent = Parameters<NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>>[0]
type Position = { row: string; date: string }
const cellId = (row: string, date: string) => `place-${row}-${date}`
type Props = { host: DashboardHost; documentPath: string; colorScheme?: 'light' | 'dark' }

export function PlacesScreen({ host, documentPath, colorScheme }: Props) {
  const scheme = useColorScheme()
  const [state, setState] = useState<{ path: string; config: z.infer<typeof screenSchema>['business_calendar']['operation']; window: ReturnType<typeof placesCalendarWindowSchema.parse> } | { path: string; failure: string }>()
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
        const config = screenSchema.parse(await host.request(documentPath, 'GET', undefined, controller.signal)).business_calendar.operation
        const window = placesCalendarWindowSchema.parse(await host.request(config.endpoint, 'GET', undefined, controller.signal))
        if (!controller.signal.aborted) { select(null); setAnchor(null); keyAnchor.current = undefined; dragStart.current = null; setState({ path: documentPath, config, window }) }
      } catch (cause) { if (!controller.signal.aborted) setState({ path: documentPath, failure: cause instanceof Error ? cause.message : String(cause) }) }
    })()
    return () => controller.abort()
  }, [host, documentPath, attempt])
  const current = state?.path === documentPath ? state : undefined
  const config = current && 'config' in current ? current.config.places : undefined
  const colors = config?.presentation.theme[(colorScheme ?? scheme) === 'dark' ? 'dark' : 'light']
  const dates = useMemo(() => current && 'window' in current ? Array.from({ length: Math.max(0, Math.round((Date.parse(current.window.to) - Date.parse(current.window.from)) / 86_400_000)) }, (_, index) => addLocalDays(current.window.from, index)) : [], [current])
  if (!current || !config || !colors || !('window' in current)) {
    return <View style={styles.notice}>{current && 'failure' in current
      ? <><Text accessibilityRole="alert">{current.failure}</Text><Pressable accessibilityRole="button" onPress={retry}><Text>↻</Text></Pressable></>
      : <ActivityIndicator />}</View>
  }
  const { labels, step, edit_to: editTo, presentation } = config
  const placeLink = (place: { kind: string; id: string }) => `${step.today.split('?')[0]}?${new URLSearchParams(place.kind === 'location' ? { location_id: place.id } : { product_id: place.id })}`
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
      accessibilityLabel={`${row.place.name} · ${day.date} · ${day.held ? day.held.text : day.closed ? labels.blocked : text}`}
      onPress={() => choose(row.id, day.date)}
      style={[styles.cell, { width: presentation.day_column_width, minHeight: presentation.row_height, borderColor: colors.border, backgroundColor: marked ? colors.accent : day.closed || day.held ? colors.card : colors.background }]}>
      <Text style={{ color: marked ? colors.background : day.closed || day.held ? colors.secondary : colors.text, fontSize: 12, textDecorationLine: day.closed && !day.held ? 'line-through' : 'none' }}>{text}</Text>
      {day.booked > 0 && <Text style={{ color: marked ? colors.background : colors.accent, fontSize: 11 }}>{labels.booked.replace('{value_1}', String(day.booked))}</Text>}
    </Pressable>
  }
  return <View style={[styles.screen, { backgroundColor: colors.background }]}>
    <View style={styles.header}>
      <Text style={{ color: colors.text, fontWeight: '600', flex: 1 }}>{dates[0]} – {dates.at(-1)}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={labels.previous} onPress={() => go(step.previous)}><ChevronLeft size={20} color={colors.text} /></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={labels.today} onPress={() => go(step.today)}><Text style={{ color: colors.text }}>{labels.today}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={labels.next} onPress={() => go(step.next)}><ChevronRight size={20} color={colors.text} /></Pressable>
    </View>
    {rows.length === 0 ? <View style={styles.notice}><Text style={{ color: colors.secondary }}>{labels.empty}</Text></View> : <ScrollView testID="places-grid" accessibilityLabel={labels.grid} style={styles.grid}>
      <ScrollView horizontal>
        <View>
          <View style={styles.row}>
            <View style={{ width: presentation.home_column_width, height: presentation.day_header_height }} />
            {dates.map(date => <View key={date} style={{ width: presentation.day_column_width, height: presentation.day_header_height, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: colors.secondary, fontSize: 12 }}>{date.slice(5)}</Text></View>)}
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
      <Text style={{ color: colors.text }}>{selected.start} – {selected.end}</Text>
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
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 8, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
  notice: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
})
