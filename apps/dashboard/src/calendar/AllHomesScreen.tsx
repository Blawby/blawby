import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator, Animated, FlatList, Image, Platform, Pressable, ScrollView, StyleSheet,
  Text, TextInput, View, useColorScheme, useWindowDimensions,
} from 'react-native'
import type { ListRenderItem, NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import type { DashboardHost } from '../host'
import { homeCalendarViewportSchema } from '../../../../shared/home-calendar-viewport'
import { addLocalDays } from '../../../../shared/calendar-date'
import { useHomeCalendar } from './data'
import type { CalendarRow, CalendarStay } from './data'

type Document = ReturnType<typeof homeCalendarViewportSchema.parse>
type Colors = Document['presentation']['theme']['light']
type Props = { host: DashboardHost; documentPath: string; initialDocument?: unknown; colorScheme?: 'light' | 'dark' }
type Position = { firstDay: string; dayFraction: number; firstHome?: string }
type Selected = { ids: string[]; start: string; end: string }
type Column = { date: string; header: string; label: string }
type NightPrice = { visible: string; spoken: string }
// Only the originating workspace and route can restore the pending Back destination.
let returnTo: { scope: string; position: Position; selected: Selected | null; search: string } | undefined

function descriptor(value: unknown): Document {
  return homeCalendarViewportSchema.parse(value && typeof value === 'object' && 'all_homes' in value ? value.all_homes : undefined)
}

export function AllHomesScreen({ host, documentPath, initialDocument, colorScheme }: Props) {
  const [document, setDocument] = useState<{ path: string; value: Document }>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(n => n + 1), [])
  useEffect(() => host.subscribeRefresh(retry), [host, retry])
  useEffect(() => {
    const controller = new AbortController()
    setError(undefined)
    async function load() {
      try {
        const raw = initialDocument !== undefined && attempt === 0 ? initialDocument : await host.request(documentPath, 'GET', undefined, controller.signal)
        const value = descriptor(raw)
        if (!controller.signal.aborted) setDocument({ path: documentPath, value })
      } catch (cause) {
        if (!controller.signal.aborted) {
          setDocument(undefined)
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }
    }
    void load()
    return () => controller.abort()
  }, [host, documentPath, attempt, initialDocument])
  if (error) return <View style={styles.notice}><Text accessibilityRole="alert">{error}</Text><Pressable accessibilityRole="button" accessibilityLabel="Retry" onPress={retry}><Text>↻</Text></Pressable></View>
  if (document?.path !== documentPath) return <ActivityIndicator />
  const scope = JSON.stringify([host.apiBaseUrl, document.value.organization_id, document.value.viewport.endpoint, documentPath])
  return <Calendar key={scope} scope={scope} host={host} document={document.value} revision={attempt} colorScheme={colorScheme} />
}

function Control({ label, text = label, action, colors, disabled = false }: {
  label: string; text?: string; action: () => void; colors: Colors; disabled?: boolean
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    style={styles.control} onPress={action}><Text style={{ color: disabled ? colors.secondary : colors.text }}>{text}</Text></Pressable>
}

type RowProps = {
  row: CalendarRow; columns: Column[]; bookings: ReadonlyMap<string, CalendarStay>
  left: number; homeWidth: number; cellWidth: number; rowHeight: number; trackWidth: number
  offset: Animated.Value; colors: Colors; labels: Document['labels']; selected: Pick<Selected, 'start' | 'end'> | null
  money: (amount: number, currency: string, digits: number) => NightPrice
  press: (row: CalendarRow, day?: string) => void
  drag: (phase: 'start' | 'extend', row: CalendarRow, day: string) => void
  keyDown: (event: GridKeyEvent, row: CalendarRow, day: string) => void
}
type GridKeyEvent = Parameters<NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>>[0]
const nightId = (id: string, date: string) => 'night-' + id + '-' + date
const homeKey = (row: CalendarRow) => row.home.product_id

const HomeRow = memo(function HomeRow({ row, columns, bookings, left, homeWidth, cellWidth, rowHeight, trackWidth, offset, colors, labels, selected, money, press, drag, keyDown }: RowProps) {
  const { home, nights } = row
  const picked = selected !== null
  const cells: React.ReactNode[] = []
  for (let i = 0; i < columns.length; i++) {
    const column = columns[i]!
    const night = nights.get(column.date)
    const booking = night?.booking_id ? bookings.get(night.booking_id) : undefined
    const blocked = night?.closed || night?.available === false
    const price = night && !night.booking_id && !blocked && night.price_minor !== null
      ? money(night.price_minor, home.currency, row.currency_fraction_digits) : null
    const value = booking ? booking.guest_name ?? labels.held : night?.booking_id ? labels.held
      : !night ? '…' : blocked ? (night.closed ? labels.blocked : labels.held) : price?.visible ?? labels.no_price
    const active = selected !== null && column.date >= selected.start && column.date <= selected.end
    // A reservation is one continuous control, clipped to the dates currently drawn.
    let span = 1
    if (booking) while (i + span < columns.length && nights.get(columns[i + span]!.date)?.booking_id === booking.booking_id) span++
    cells.push(<Pressable key={column.date} nativeID={nightId(home.product_id, column.date)} testID={nightId(home.product_id, column.date)}
      accessibilityRole="button" accessibilityLabel={[home.internal_name, column.label, price?.spoken ?? value].join(', ')}
      accessibilityState={{ selected: active, disabled: !night }}
      disabled={!night} onPress={() => press(row, column.date)}
      {...(Platform.OS === 'web' ? {
        onKeyDown: (e: GridKeyEvent) => keyDown(e, row, column.date),
        onPointerDown: ({ nativeEvent }) => {
          if (nativeEvent.pointerType === 'mouse' && nativeEvent.button === 0) drag('start', row, column.date)
        },
        onPointerEnter: ({ nativeEvent }) => {
          if (nativeEvent.pointerType === 'mouse' && nativeEvent.buttons === 1) drag('extend', row, column.date)
        },
      } : {})}
      style={[styles.night, { width: cellWidth * span, height: rowHeight, borderColor: colors.border,
        backgroundColor: active ? colors.accent : colors.background }]}>
      <Text numberOfLines={1} style={[styles.nightText, booking && styles.booking, { color: active ? colors.background : colors.text },
        booking && { backgroundColor: colors.card, borderColor: colors.accent }]}>{value}</Text>
    </Pressable>)
    i += span - 1
  }
  return <View style={{ height: rowHeight, width: trackWidth, borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth }}>
    <View style={[styles.cells, { left }]}>{cells}</View>
    <Animated.View style={[styles.pinned, { width: homeWidth, height: rowHeight, backgroundColor: colors.background, transform: [{ translateX: offset }] }]}>
      <Pressable style={styles.home} accessibilityRole="button" accessibilityLabel={home.internal_name}
        accessibilityState={{ selected: picked }} onPress={() => press(row)}>
        {home.photos[0] && <Image source={{ uri: home.photos[0].url }} resizeMethod="resize" accessible={false} style={styles.cover} />}
        <Text numberOfLines={2} style={{ flexShrink: 1, color: picked ? colors.accent : colors.text, fontWeight: '600' }}>{home.internal_name}</Text>
      </Pressable>
    </Animated.View>
  </View>
})

function Calendar({ host, document, scope, revision, colorScheme }: { host: DashboardHost; document: Document; scope: string; revision: number; colorScheme?: Props['colorScheme'] }) {
  const { viewport, presentation: p, labels } = document
  const systemScheme = useColorScheme()
  const colors = p.theme[(colorScheme ?? systemScheme) === 'dark' ? 'dark' : 'light']
  const [restored] = useState(() => returnTo?.scope === scope ? returnTo : undefined)
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; returnTo = undefined; return () => { mounted.current = false } }, [])
  const firstHome = useRef(restored?.position.firstHome)
  const [search, setSearch] = useState(restored?.search ?? document.search ?? '')
  const [selected, select] = useState<Selected | null>(restored?.selected ?? null)
  const [actionError, setActionError] = useState('')
  const [layout, setLayout] = useState({ width: 0, height: 0 })
  const fontScale = useWindowDimensions().fontScale
  const cellWidth = Math.ceil(p.day_column_width * Math.max(1, fontScale))
  const homeWidth = Math.min(p.home_column_width, Math.floor(layout.width * 0.44))
  const bodyWidth = layout.width - homeWidth
  const rowHeight = Math.ceil(p.row_height * Math.max(1, fontScale))
  const dayCount = Math.max(1, Math.ceil(bodyWidth / cellWidth))
  // Empty track on either side lets the native scroller fling. It never determines API dates.
  const runway = Math.max(31, dayCount * 3)
  const [origin, setOrigin] = useState(() => addLocalDays(restored?.position.firstDay ?? viewport.anchor, -runway))
  // Keep the exact position for Back. React only needs an update when a date enters or leaves the viewport.
  const [column, setColumn] = useState(() => runway + (restored?.position.dayFraction ?? 0))
  const liveColumn = useRef(column)
  const [initialOffset] = useState(() => ({ x: column * cellWidth, y: 0 }))
  const [offset] = useState(() => new Animated.Value(initialOffset.x))
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const list = useRef<FlatList<CalendarRow>>(null)
  const needsAlignment = useRef(true)
  const pendingHome = useRef(restored?.position.firstHome)
  const focused = useRef<string | undefined>(undefined)
  const trackOrigin = useRef(origin)
  const trackDays = runway * 2 + dayCount
  const width = homeWidth + cellWidth * trackDays
  const viewportColumns = bodyWidth / cellWidth
  const first = Math.floor(column)
  const count = Math.max(1, Math.ceil(column + viewportColumns) - first)
  const firstDay = useMemo(() => addLocalDays(origin, first), [origin, first])
  const window = useMemo(() => bodyWidth > 0 ? { from: firstDay, to: addLocalDays(firstDay, count) } : null, [bodyWidth, firstDay, count])
  const read = useCallback((path: string, signal: AbortSignal) => host.request(path, 'GET', undefined, signal), [host])
  const data = useHomeCalendar({ scope, operation: viewport, viewport: window, read, revision })
  const rows = useMemo(() => {
    const term = search.trim().toLocaleLowerCase(host.language)
    return term ? data.rows.filter(({ home }) => [home.internal_name, home.name, home.address?.address, home.address?.city].join(' ').toLocaleLowerCase(host.language).includes(term)) : data.rows
  }, [data.rows, search, host.language])
  const selectedRows = selected ? data.rows.filter(row => selected.ids.includes(row.home.product_id) && row.night_editor) : []
  const format = useMemo(() => ({
    header: new Intl.DateTimeFormat(host.language, { weekday: 'short', day: 'numeric', timeZone: 'UTC' }),
    date: new Intl.DateTimeFormat(host.language, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }),
    month: new Intl.DateTimeFormat(host.language, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
  }), [host.language])
  const columns = useMemo(() => Array.from({ length: count }, (_, index) => {
    const date = addLocalDays(firstDay, index)
    const instant = new Date(date + 'T00:00:00Z')
    return { date, header: format.header.format(instant), label: format.date.format(instant) }
  }), [firstDay, count, format])
  const language = host.language
  const money = useMemo(() => {
    const currencies = new Map<string, { visible: Intl.NumberFormat; spoken: Intl.NumberFormat; amounts: Map<number, NightPrice> }>()
    for (const { home, currency_fraction_digits: digits } of data.rows) {
      const currency = home.currency
      const key = currency + ':' + digits
      if (currencies.has(key)) continue
      const options = { style: 'currency', currency, maximumFractionDigits: digits } as const
      currencies.set(key, {
        visible: new Intl.NumberFormat(language, { ...options, currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0 }),
        spoken: new Intl.NumberFormat(language, { ...options, currencyDisplay: 'name', minimumFractionDigits: digits }),
        amounts: new Map(),
      })
    }
    return (amount: number, currency: string, digits: number) => {
      const formatters = currencies.get(currency + ':' + digits)!
      const cached = formatters.amounts.get(amount)
      if (cached) return cached
      const major = amount / 10 ** digits
      const price = { visible: formatters.visible.format(major), spoken: formatters.spoken.format(major) }
      formatters.amounts.set(amount, price)
      return price
    }
  }, [data.rows, language])
  const left = homeWidth + first * cellWidth

  const jump = useCallback((day: string, fraction = 0) => {
    liveColumn.current = runway + fraction
    trackOrigin.current = addLocalDays(day, -runway)
    setOrigin(trackOrigin.current)
    setColumn(liveColumn.current)
    needsAlignment.current = !scroll.current
    if (scroll.current) {
      const x = liveColumn.current * cellWidth
      scroll.current.scrollTo({ x, animated: false })
      offset.setValue(x)
    }
  }, [runway, cellWidth, offset])
  function align() {
    if (!needsAlignment.current || !scroll.current || !layout.width) return
    needsAlignment.current = false
    const x = liveColumn.current * cellWidth
    scroll.current.scrollTo({ x, animated: false })
    offset.setValue(x)
  }
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { x: offset } } }], {
    useNativeDriver: Platform.OS !== 'web',
    listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (needsAlignment.current) return
      const next = Math.max(0, event.nativeEvent.contentOffset.x) / cellWidth
      const index = Math.floor(next)
      if (Platform.OS === 'web' && (index === 0 || index + dayCount >= trackDays)) {
        jump(addLocalDays(trackOrigin.current, index), next - index)
        return
      }
      const previous = liveColumn.current
      liveColumn.current = next
      if (Math.floor(previous) !== index || Math.ceil(previous + viewportColumns) !== Math.ceil(next + viewportColumns)) setColumn(next)
    },
  }), [cellWidth, dayCount, offset, jump, trackDays, viewportColumns])
  function settle(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const next = Math.max(0, event.nativeEvent.contentOffset.x) / cellWidth
    const index = Math.floor(next)
    if (index < dayCount || index + 2 * dayCount > trackDays) jump(addLocalDays(trackOrigin.current, index), next - index)
  }
  const rememberRows = useRef(({ viewableItems }: { viewableItems: Array<{ item: CalendarRow; isViewable: boolean }> }) => {
    const top = viewableItems.find(item => item.isViewable)
    if (top) firstHome.current = top.item.home.product_id
  }).current
  const restoreRow = useCallback(() => {
    if (!pendingHome.current || !rows.length) return
    const index = rows.findIndex(row => row.home.product_id === pendingHome.current)
    pendingHome.current = undefined
    if (index > 0) list.current?.scrollToIndex({ index, animated: false })
  }, [rows])
  const open = useCallback(async (to: string, query?: Record<string, string>) => {
    const index = Math.floor(liveColumn.current)
    const position = { firstDay: addLocalDays(trackOrigin.current, index), dayFraction: liveColumn.current - index, firstHome: firstHome.current }
    returnTo = { scope, position, selected, search }
    setActionError('')
    try {
      const url = new URL(to, host.apiBaseUrl)
      for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value)
      await host.openRoute({ to: url.pathname + url.search, presentation: 'page' })
    } catch (cause) {
      if (mounted.current) {
        setActionError(cause instanceof Error ? cause.message : String(cause))
        returnTo = undefined
      }
    }
  }, [host, scope, search, selected])
  const dragStart = useRef<{ row: CalendarRow; day: string } | null>(null)
  const dragged = useRef(false)
  const drag = useCallback((phase: 'start' | 'extend', row: CalendarRow, day: string) => {
    if (phase === 'start') {
      dragged.current = false
      dragStart.current = row.night_editor && !row.nights.get(day)?.booking_id ? { row, day } : null
      return
    }
    const start = dragStart.current
    if (!start || (start.day === day && start.row === row)) return
    const first = rows.findIndex(item => item.home.product_id === start.row.home.product_id)
    const last = rows.indexOf(row)
    if (first < 0 || last < 0) return
    const group = rows.slice(Math.min(first, last), Math.max(first, last) + 1)
    if (group.some(item => !item.night_editor)) return
    dragged.current = true
    select({ ids: group.map(item => item.home.product_id), start: day < start.day ? day : start.day, end: day < start.day ? start.day : day })
  }, [rows])
  const press = useCallback((row: CalendarRow, day?: string) => {
    if (day && dragged.current) { dragged.current = false; return }
    const id = row.home.product_id
    if (!day) {
      if (!selected || !row.night_editor) { void open(row.to); return }
      const ids = selected.ids.includes(id) ? selected.ids.filter(entry => entry !== id) : [...selected.ids, id]
      select(ids.length ? { ...selected, ids } : null)
      return
    }
    const night = row.nights.get(day)
    if (!night) return
    const stay = night.booking_id ? data.bookings.get(night.booking_id) : undefined
    if (stay?.to) { void open(stay.to); return }
    if (!row.night_editor || night.booking_id || !night.available && !night.closed) { void open(row.to, { date: day }); return }
    if (selected?.ids.includes(id)) {
      select({ ...selected, start: day < selected.start ? day : selected.start, end: day < selected.start ? selected.start : day })
    } else select({ ids: [id], start: day, end: day })
  }, [data.bookings, open, selected])
  const focusCell = useCallback(() => {
    if (Platform.OS !== 'web' || !focused.current) return
    const element = globalThis.document?.getElementById(focused.current)
    if (element) { element.focus({ preventScroll: true }); focused.current = undefined }
  }, [])
  const keyDown = useCallback((event: GridKeyEvent, row: CalendarRow, day: string) => {
    if (event.nativeEvent.key === 'Escape') { select(null); return }
    const directions: Record<string, [number, number]> = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }
    const direction = directions[event.nativeEvent.key]
    if (!direction) return
    event.preventDefault()
    const index = Math.max(0, Math.min(rows.length - 1, rows.indexOf(row) + direction[0]))
    const next = rows[index]!
    let date = addLocalDays(day, direction[1])
    if (direction[1] > 0) {
      const id = row.nights.get(day)?.booking_id
      const stay = id && data.bookings.get(id)
      if (stay && stay.check_out_date > date) date = stay.check_out_date
    }
    const targetID = next.nights.get(date)?.booking_id
    const targetStay = targetID && data.bookings.get(targetID)
    if (targetStay && window && date >= window.from && date < window.to) {
      date = targetStay.check_in_date < window.from ? window.from : targetStay.check_in_date
    }
    if (event.nativeEvent.shiftKey && next.night_editor) {
      const initial = selected ?? { ids: [row.home.product_id], start: day, end: day }
      select({ ids: [...new Set([...initial.ids, next.home.product_id])], start: date < initial.start ? date : initial.start, end: date < initial.start ? initial.start : date })
    }
    focused.current = nightId(next.home.product_id, date)
    if (window && (date < window.from || date >= window.to)) jump(date)
    if (direction[0]) list.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 })
    requestAnimationFrame(focusCell)
  }, [data.bookings, focusCell, jump, rows, selected, window])
  const rowLayout = useCallback((_: ArrayLike<CalendarRow> | null | undefined, index: number) =>
    ({ length: rowHeight, offset: rowHeight * index, index }), [rowHeight])
  const updateRows = useCallback(() => { restoreRow(); focusCell() }, [restoreRow, focusCell])
  const renderRow = useCallback<ListRenderItem<CalendarRow>>(({ item }) => (
    <HomeRow row={item} columns={columns} bookings={data.bookings} left={left}
      homeWidth={homeWidth} cellWidth={cellWidth} rowHeight={rowHeight} trackWidth={width}
      offset={offset} colors={colors} labels={labels} selected={selected?.ids.includes(item.home.product_id) ? selected : null}
      money={money} press={press} drag={drag} keyDown={keyDown} />
  ), [columns, data.bookings, left, homeWidth, cellWidth, rowHeight, width, offset, colors, labels, selected, money, press, drag, keyDown])
  return <View style={[styles.screen, { backgroundColor: colors.background }]}
    onPointerUp={() => { dragStart.current = null }} onPointerCancel={() => { dragStart.current = null }}>
    <View style={styles.toolbar}>
      <Control label={labels.previous} text="‹" colors={colors} action={() => jump(addLocalDays(firstDay, -dayCount))} />
      <Text accessibilityRole="header" style={[styles.month, { color: colors.text }]}>{format.month.format(new Date(firstDay + 'T00:00:00Z'))}</Text>
      <Control label={labels.next} text="›" colors={colors} action={() => jump(addLocalDays(firstDay, dayCount))} />
      <Control label={labels.today} colors={colors} action={() => jump(document.today)} />
      <TextInput value={search} onChangeText={text => { setSearch(text); list.current?.scrollToOffset({ offset: 0, animated: false }) }}
        placeholder={labels.search_homes} accessibilityLabel={labels.search_homes} placeholderTextColor={colors.secondary}
        style={[styles.search, { color: colors.text, borderColor: colors.border }]} />
      {document.add_stay_to && <Control label={labels.add_stay} text="＋" colors={colors} action={() => { void open(document.add_stay_to!) }} />}
      {document.settings_to && <Control label={p.settings_label} text="⚙" colors={colors} action={() => { void open(document.settings_to!) }} />}
    </View>
    {(actionError || data.error) && <View style={styles.notice}>
      <Text accessibilityRole="alert" style={{ color: colors.text }}>{actionError || data.error?.message}</Text>
      {data.error && <Control label={labels.retry} colors={colors} action={data.reload} />}
    </View>}
    <View style={styles.screen} onLayout={({ nativeEvent: { layout: box } }) => {
      if (box.width !== layout.width || box.height !== layout.height) {
        setColumn(liveColumn.current)
        setLayout({ width: box.width, height: box.height })
      }
    }}>
      {layout.width > 0 && layout.height > 0 && <Animated.ScrollView ref={scroll} testID="all-homes-date-scroll" horizontal directionalLockEnabled nestedScrollEnabled
        style={styles.screen} scrollEventThrottle={16} showsHorizontalScrollIndicator={false}
        contentOffset={initialOffset} onContentSizeChange={align}
        onScroll={onScroll}
        onMomentumScrollEnd={settle} onScrollEndDrag={settle}>
        <View style={{ width, height: layout.height }}>
          <View style={{ height: p.day_header_height, justifyContent: 'center' }}>
            <View style={[styles.cells, { left }]}>{columns.map(col => <Text key={col.date} style={[styles.day, { width: cellWidth, color: colors.text }]}>{col.header}</Text>)}</View>
            <Animated.View style={[styles.pinned, { width: homeWidth, backgroundColor: colors.background, transform: [{ translateX: offset }] }]} />
          </View>
          <FlatList ref={list} data={rows} testID="all-homes-grid" nestedScrollEnabled
            getItemLayout={rowLayout}
            initialNumToRender={Math.max(1, Math.ceil(layout.height / rowHeight))}
            windowSize={3} keyExtractor={homeKey} onViewableItemsChanged={rememberRows}
            onContentSizeChange={updateRows} renderItem={renderRow}
          />
        </View>
      </Animated.ScrollView>}
      {!rows.length && !data.error && <View style={styles.overlay} pointerEvents="box-none">
        {data.loading || !layout.width ? <ActivityIndicator accessibilityLabel={labels.loading} /> : <Text style={{color: colors.secondary}}>{labels.empty}</Text>}
        {!search && !data.loading && document.airbnb_setup && <Control colors={colors} label={document.airbnb_setup.label} action={() => { void open(document.airbnb_setup!.to) }} />}
      </View>}
    </View>
    {selected && selectedRows.length > 0 && <View style={[styles.toolbar, { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border }]}>
      <Text style={{color: colors.text}}>{selected.start} – {selected.end}</Text>
      <Control label={labels.edit_selection} colors={colors} disabled={selectedRows.length !== selected.ids.length} action={() => {
        const first = selectedRows[0]!
        void open(first.night_editor!.to, { date: selected.start, from: selected.start, to: addLocalDays(selected.end, 1), product_ids: JSON.stringify(selectedRows.map(row => row.home.product_id)) })
      }} />
      <Control label={labels.cancel} colors={colors} action={() => select(null)} />
    </View>}
  </View>
}

const styles = StyleSheet.create({
  screen: { flex: 1, minHeight: 0, minWidth: 0 },
  toolbar: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', paddingHorizontal: 8, gap: 4 },
  control: { paddingHorizontal: 10, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  month: { fontWeight: '600', fontSize: 16 }, day: { textAlign: 'center', fontWeight: '600', fontSize: 13 },
  search: { minHeight: 40, minWidth: 115, flexGrow: 1, flexBasis: 115, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 8 },
  cells: { position: 'absolute', top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center' },
  pinned: { position: 'absolute', zIndex: 1, top: 0, bottom: 0, left: 0 },
  home: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  cover: { width: 30, height: 30, borderRadius: 5 },
  night: { justifyContent: 'center', alignItems: 'stretch', borderLeftWidth: StyleSheet.hairlineWidth },
  nightText: { textAlign: 'center', fontSize: 13, paddingHorizontal: 3 },
  booking: { borderLeftWidth: 3, borderRadius: 6, textAlign: 'left', fontWeight: '600', paddingVertical: 5 },
  overlay: { position: 'absolute', top: 64, left: 0, right: 0, alignItems: 'center' },
  notice: { alignItems: 'center', justifyContent: 'center', padding: 8 },
})
