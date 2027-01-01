import React, { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMessage } from '../catalog/ink'
import { ActivityIndicator, Animated, FlatList, Image, Platform, Pressable, ScrollView, StyleSheet, View, useColorScheme, useWindowDimensions } from 'react-native'
import { Text } from '../Typography'
import { Modal, dialogOpen } from '../Dialog'
import type { LayoutChangeEvent, ListRenderItem, NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import type { DashboardHost, DashboardProps, HostRoute } from '../host'
import { CatalogReadPlaceholder } from '../catalog/CatalogReadPlaceholder'
import { ChevronRight, Plus, Search, X } from '../Glyphs'
import { ArrowUp, ChevronDown, ChevronLeft, List, Settings, TriangleAlert } from '../ScreenGlyphs'
import { homeCalendarScopeSchema, type homeCalendarViewportSchema, type HomeCalendarWindow } from '../../../../shared/home-calendar-viewport'
import { calendarNightRanges, homeCalendarToday, parseCalendarEditorHomeIds } from '../../../../shared/business-calendar'
import { addLocalDays, calendarDayOffset } from '../../../../shared/calendar-date'
import { NIGHTS_SELECTION } from '../../../../shared/dashboard-route'
import { BookingSearch } from './BookingSearch'
import { nightSheetPreview, stayCoversNight, useHomeCalendar } from './data'
import { ReservationBar } from './ReservationBar'
import { allHomesColumns, allHomesDateLabels, allHomesGeometry, allHomesVisual, calendarHomeTo, calendarNightSelects, calendarOpensReservation, homeMinimumLabel, nightAmountFontSize, nightWords, stayLanes, staysInView, type HomeStays } from '../../../../shared/all-homes-layout'
import { calendarFramePressEnd, dashboardFrameId, finishDashboardFrame, takeCalendarFrameNight } from '../../../../shared/dashboard-frame'
import type { CalendarRow, CalendarStay } from './data'
import { Backdrop } from '../Backdrop'
import { pullControl } from '../pull'
import { SearchField } from '../FormControls'
import { AnchoredMenu } from '../MenuPopover'
import { EmptyPanel, RoundButton } from '../catalog/Chrome'
import { useLink } from '../catalog/link'
import { FailureCard } from '../FailureCard'
import { dashboardPresentation } from '../../../../shared/dashboard-presentation'
import { inkOf } from '../ink'
import { formatCalendarRange } from '../../../../utils/timezone'
import { Button } from '../agreement/ui'

type Document = ReturnType<typeof homeCalendarViewportSchema.parse>
type HomeCalendarScope = ReturnType<typeof homeCalendarScopeSchema.parse>
type Colors = Document['presentation']['theme']['light']
type Props = { host: DashboardHost; documentPath: string; initialDocument?: unknown; colorScheme?: 'light' | 'dark'; route?: string; unreadable?: DashboardProps['unreadable']
  /** The scope already validated by the enclosing Calendar document. */
  scope?: HomeCalendarScope
  /** The calendar document's failed read, shown on the grid that hides it. */
  failure?: { message: string; retry: () => void }
  /** Reads that document again, for a pull on the grid. */
  reload?: () => Promise<void>
  /** The calendar document's other views, each the calendar at another route, with the one shown: a business that takes more than stays. */
  views?: { choices: { value: string; label: string; icon?: string; to?: string }[]; active?: string }
  /** What the calendar document adds beside a stay. */
  actions?: { id: string; label: string; icon?: string; to?: string }[] }
type RowPosition = { home: string; fraction: number; atEnd: boolean }
type Position = { firstDay: string; dayFraction: number; row?: RowPosition }
type GridPosition = { home: string; date: string }
/** Selected nights: from `start` to `end`, the last night, or, when the host chose separate dates, each of `ranges` (first and last nights). */
type Selected = { ids: string[]; start: string; end: string; ranges?: Array<[string, string]> }
const picks = (selected: Pick<Selected, 'start' | 'end' | 'ranges'>, date: string) => (selected.ranges ?? [[selected.start, selected.end]]).some(([start, end]) => date >= start && date <= end)
const sameDates = (a: Selected, b: Selected) => JSON.stringify(a.ranges ?? [[a.start, a.end]]) === JSON.stringify(b.ranges ?? [[b.start, b.end]])
type Column = { date: string; weekday: string; day: string; label: string; today: boolean }
// Only the originating session, workspace, and route can restore the pending Back destination.
let returnTo: { scope: string; documentPath: string; openAt?: string; position: Position; selected: Selected | null; search: string; routeSearch?: string; reveal?: string } | undefined

function descriptor(scope: HomeCalendarScope) {
  return { value: scope.all_homes, session_id: scope.session_id, first: scope.all_homes_window }
}

export function AllHomesScreen(props: Props) {
  return props.scope === undefined ? <ReadAllHomes {...props} /> : <CarriedAllHomes {...props} scope={props.scope} />
}

/** The grid inside the calendar's document: each read of that document is a new scope and its first dates. */
function CarriedAllHomes({ host, documentPath, colorScheme, route, scope, failure, views, actions, reload }: Props & { scope: HomeCalendarScope }) {
  const calendar = useMemo(() => descriptor(scope), [scope])
  const [reads, setReads] = useState({ scope, revision: 0 })
  if (reads.scope !== scope) setReads({ scope, revision: reads.revision + 1 })
  const key = JSON.stringify([host.apiBaseUrl, calendar.session_id, calendar.value.organization_id, calendar.value.viewport.endpoint])
  return <Calendar key={JSON.stringify([key, documentPath])} scope={key} documentPath={documentPath} host={host} document={calendar.value}
    first={calendar.first} revision={reads.revision} refreshing={false} scopeError={failure?.message} retryScope={failure?.retry} colorScheme={colorScheme} webRoute={Platform.OS === 'web' ? route : undefined} route={route} views={views?.choices} activeView={views?.active} actions={actions} reload={reload} />
}

function ReadAllHomes({ host, documentPath, initialDocument, colorScheme, route, unreadable }: Props) {
  const say = useMessage(undefined, host)
  const [document, setDocument] = useState<ReturnType<typeof descriptor> & {
    path: string; revision: number
  }>()
  const [failure, setFailure] = useState<{ path: string; revision: number; message: string }>()
  const [attempt, setAttempt] = useState(0)
  const currentHost = useRef(host)
  currentHost.current = host
  const drawn = useRef(document?.path)
  drawn.current = document?.path
  const { subscribeRefresh } = host
  const retry = useCallback(() => setAttempt(n => n + 1), [])
  // One home's change is read by the grid; anything else reads the calendar again.
  useEffect(() => subscribeRefresh((reason) => { if (typeof reason !== 'object') retry() }), [subscribeRefresh, retry])
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const raw = initialDocument !== undefined && attempt === 0 ? initialDocument : await currentHost.current.request(documentPath, 'GET', undefined, controller.signal)
        const calendar = descriptor(homeCalendarScopeSchema.parse(raw))
        if (!controller.signal.aborted) setDocument({ path: documentPath, revision: attempt, ...calendar })
      } catch (cause) {
        if (controller.signal.aborted) return
        setFailure({ path: documentPath, revision: attempt, message: say(cause, 'document', unreadable?.title) })
      }
    }
    void load()
    return () => controller.abort()
  }, [documentPath, attempt, initialDocument, say, unreadable?.title])
  const error = failure?.path === documentPath && failure.revision === attempt
    ? failure.message : undefined
  if (document?.path !== documentPath) {
    return <CatalogReadPlaceholder unread={error ?? ''} unreadable={unreadable} retry={retry} scheme={colorScheme} origin={host.apiBaseUrl} />
  }
  const scope = JSON.stringify([host.apiBaseUrl, document.session_id, document.value.organization_id, document.value.viewport.endpoint])
  const webRoute = Platform.OS === 'web' ? route : undefined
  return <Calendar key={JSON.stringify([scope, documentPath])} scope={scope} documentPath={documentPath} host={host} document={document.value}
    first={document.first} revision={document.revision}
    refreshing={document.revision !== attempt && !error} scopeError={error} retryScope={retry} colorScheme={colorScheme} webRoute={webRoute} route={route} />
}

function Control({ label, icon: Icon, action, colors, size = 44, selected, disabled = false }: {
  label: string; icon?: typeof ChevronLeft; action: () => void; colors: Colors; size?: number;
  selected?: boolean; disabled?: boolean
}) {
  const color = disabled ? colors.secondary : colors.text
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={selected === undefined ? undefined : { selected }} disabled={disabled}
    style={({ pressed }) => [styles.control, Icon && styles.iconControl, {
      minHeight: size, minWidth: size, borderRadius: size / 2,
      backgroundColor: pressed || selected ? colors.border : undefined,
    }]} onPress={action}>
    {Icon ? <Icon size={19} color={color} /> : <Text style={[styles.controlLabel, { color }]}>{label}</Text>}
  </Pressable>
}

/** Each stay's bars by booking: the stay itself, or the parts of one moved partway through. */
type StayParts = Map<string, CalendarStay[]>
const stayAt = (stays: StayParts, bookingId: string, productId: string, date: string) =>
  stays.get(bookingId)?.some(stay => stayCoversNight(stay, productId, date)) ?? false

function nightStyles(cellWidth: number, rowHeight: number, colors: Colors) {
  return {
    size: { width: cellWidth, height: rowHeight, borderColor: colors.border },
    normal: { backgroundColor: colors.background },
    selected: { backgroundColor: colors.accent },
    today: { backgroundColor: colors.today_fill },
    todayRing: { borderWidth: 2, borderColor: colors.accent },
    closed: { backgroundColor: colors.closed_fill },

    amount: { color: colors.secondary },
    minimum: { color: colors.text },
    activeText: { color: colors.background },
  }
}

type RowProps = {
  row: CalendarRow; to?: string; columns: Column[]; stays: StayParts; bars?: HomeStays
  left: number; homeWidth: number; bodyWidth: number; scale: number; cellWidth: number; rowHeight: number; trackWidth: number
  today: string; compact: boolean; dayLabel: (date: string) => string; offset: Animated.Value; pinnedTransform: { transform: { translateX: Animated.Value }[] }; colors: Colors; nightsStyle: ReturnType<typeof nightStyles>; labels: Document['labels']; selected: Pick<Selected, 'start' | 'end' | 'ranges'> | null
  /** The first selected night across the grid, if a selection is active. */
  selectionStart?: string
  press: (home: string, day?: string, stay?: CalendarStay) => void
  drag: (phase: 'start' | 'extend', home: string, day: string) => void
  keyDown: (event: GridKeyEvent, home: string, day: string, stay?: CalendarStay) => void
  blurStay: (bookingId: string) => void
}
type GridKeyEvent = Parameters<NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>>[0]
const nightId = (id: string, date: string) => 'night-' + id + '-' + date
const homeKey = (row: CalendarRow) => row.home.product_id

type NightProps = Pick<RowProps, 'nightsStyle' | 'colors' | 'labels' | 'press' | 'drag' | 'keyDown'> & {
  homeId: string; homeName: string; minNights: number | undefined
  night: ReturnType<CalendarRow['nights']['get']>; covered: boolean
  date: string; label: string; today: boolean; active: boolean
  /** Before the home's today: drawn faded and not selectable, as the server refuses a change to it. */
  past: boolean
  /** Where the departing stay's bar ends within this cell. */
  checkoutInset: number
  cellWidth: number
}
// One style object per smaller price size, shared by every cell that draws it; the full size adds none.
const amountSizes = new Map<number, { fontSize: number }>()
function amountSize(fontSize: number) {
  if (fontSize === allHomesVisual.nightAmount.fontSize) return null
  let style = amountSizes.get(fontSize)
  if (!style) amountSizes.set(fontSize, style = { fontSize })
  return style
}
// A date entering the viewport mounts its own cells; the other dates' cells keep their props and skip rendering.
const NightCell = memo(function NightCell({ homeId, homeName, minNights, night, covered, date, label, today, past, active, checkoutInset, cellWidth, nightsStyle, colors, labels, press, drag, keyDown }: NightProps) {
  if (covered) {
    return <View style={[styles.night, nightsStyle.size]}>
      {today && <View style={[StyleSheet.absoluteFill, nightsStyle.today]} />}
    </View>
  }
  const price = night?.priceLabel
  const { blocked, minimum, blockedLabel, value } = nightWords(night, price?.visible, minNights, labels)
  const shown = blocked ? price?.visible : value
  // A night the channel has not confirmed carries its mark in the corner.
  const channel = night?.channel?.state === 'pending' || night?.channel?.state === 'needs_review' ? night.channel : undefined
  return <Pressable nativeID={nightId(homeId, date)} testID={nightId(homeId, date)}
    accessibilityRole="button" accessibilityLabel={[homeName, label, minimum,
      value === price?.visible ? price.spoken : value, blockedLabel ? price?.spoken : undefined, channel?.detail, night?.minimum_gap?.detail].filter(Boolean).join(', ')}
    aria-selected={active} accessibilityState={{ disabled: !night || past }}
    disabled={!night || past} onPress={() => press(homeId, date)}
    {...(Platform.OS === 'web' ? {
      onKeyDown: (e: GridKeyEvent) => keyDown(e, homeId, date),
      onPointerDown: ({ nativeEvent }) => {
        if (nativeEvent.pointerType === 'mouse' && nativeEvent.button === 0) drag('start', homeId, date)
      },
      onPointerEnter: ({ nativeEvent }) => {
        if (nativeEvent.pointerType === 'mouse' && nativeEvent.buttons === 1) drag('extend', homeId, date)
      },
    } : {})}
    style={[styles.night, nightsStyle.size, styles.nightValue, checkoutInset > 0 && { paddingLeft: checkoutInset, paddingRight: 1 },
      active ? nightsStyle.selected : nightsStyle.normal, past && styles.past]}>
    {!active && (blocked || today) && <View pointerEvents="none" style={[StyleSheet.absoluteFill, blocked ? nightsStyle.closed : nightsStyle.today]} />}
    {/* A blocked night keeps its home's today mark, the date the home's own month rings. */}
    {!active && blocked && today && <View pointerEvents="none" testID={`calendar-today-${homeId}`} style={[StyleSheet.absoluteFill, nightsStyle.todayRing]} />}
    {!blocked && minimum ? <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}
      style={[styles.nightAmount, styles.nightMinimum, active ? nightsStyle.activeText : nightsStyle.minimum]}>{minimum}</Text> : null}
    {night?.sibling_closure ? <Text numberOfLines={3} style={[{ fontSize: 11, padding: 3 }, active ? nightsStyle.activeText : nightsStyle.amount]}>{night.sibling_closure.reason}</Text> : null}
    {/* A long price ("THB 12,500") is whole and smaller in its cell, never cut. */}
    {!night?.sibling_closure && (!blocked || price) && <Text numberOfLines={1}
      style={[styles.nightAmount, amountSize(nightAmountFontSize(shown ?? '', cellWidth - Math.max(0, checkoutInset - 1))),
        active ? nightsStyle.activeText : nightsStyle.amount, blocked && styles.struckPrice]}>{shown}</Text>}
    {channel ? <View pointerEvents="none" testID={`stay-homes-channel-${channel.state}`} style={styles.channelMark}>
      {channel.state === 'pending' ? <ArrowUp size={12} color={active ? colors.background : colors.secondary} /> : <TriangleAlert size={12} color={active ? colors.background : colors.accent} />}
    </View> : null}
  </Pressable>
})

/** More stays than the row can show on these nights: the count lists the stays it stands for. */
function Crowd({ crowd, testID, label, open, colors }: {
  crowd: HomeStays['crowds'][number]; testID: string; label: string; open: (stay: CalendarStay) => void; colors: Colors
}) {
  const anchor = useRef<React.ComponentRef<typeof View>>(null)
  const [listed, setListed] = useState(false)
  return <>
    <Pressable ref={anchor} testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: listed }} onPress={() => setListed(true)}
      style={{ position: 'absolute', left: crowd.left, width: crowd.right - crowd.left, top: crowd.top, height: crowd.height, alignItems: 'center', justifyContent: 'center', borderRadius: 5, backgroundColor: colors.secondary }}>
      <Text style={{ color: colors.background, fontSize: 12, fontWeight: '600' }}>+{crowd.count}</Text>
    </Pressable>
    <AnchoredMenu anchor={anchor} open={listed} close={() => setListed(false)} ink={colors} testID={testID + '-stays'}
      choices={crowd.stays.map(stay => ({ id: stay.booking_id, label: stay.label, to: stay.to, ...(stay.to ? {} : { disabled: true as const }) }))}
      choose={choice => { setListed(false); open(crowd.stays.find(stay => stay.booking_id === choice.id)!) }} />
  </>
}

const HomeRow = memo(function HomeRow({ row, to, columns, stays, bars, left, homeWidth, bodyWidth, scale, cellWidth, rowHeight, trackWidth, today, compact, dayLabel, offset, pinnedTransform, colors, nightsStyle, labels, selected, selectionStart, press, drag, keyDown, blurStay }: RowProps) {
  const { home } = row
  const picked = selected !== null
  const link = useLink()
  // A home's name adds it to the selected nights or opens its settings; where the viewer can do neither it is only its name.
  const Name = (selectionStart ? picked || (row.night_editor && selectionStart >= today) : to) ? Pressable : View
  const named = Name === View ? { accessible: true, role: 'group' as const }
    : selectionStart ? { accessibilityRole: 'button' as const, accessibilityState: { selected: picked }, onPress: () => press(home.product_id) }
    : link(to, () => press(home.product_id))
  const homeMinimum = homeMinimumLabel(labels.minimum_nights, home.min_nights)
  const minimumId = Platform.OS === 'web' && homeMinimum ? 'calendar-home-minimum-' + home.product_id : undefined
  const viewport = useMemo(() => ({ offset, cellWidth, bodyWidth }), [offset, cellWidth, bodyWidth])
  // A grid selection changes the pinned control in every row, but only selected rows draw the picked nights.
  const dateStrip = useMemo(() => {
    const cells = columns.map((column, index) => {
      const night = row.nights.get(column.date)
      const departing = bars?.bars.find(bar => bar.endsHere && bar.stay.check_out_date === column.date)
      return <NightCell key={column.date} homeId={home.product_id} homeName={home.internal_name} minNights={home.min_nights}
        night={night} covered={Boolean(night?.booking_id && stayAt(stays, night.booking_id, home.product_id, column.date))}
        date={column.date} label={column.label} today={column.date === today} past={column.date < today} active={selected !== null && picks(selected, column.date)}
        checkoutInset={departing ? departing.right - index * cellWidth : 0} cellWidth={cellWidth}
        nightsStyle={nightsStyle} colors={colors} labels={labels} press={press} drag={drag} keyDown={keyDown} />
    })
    return <View style={[styles.cells, { left }]}>{cells}{bars?.bars.map(bar => bar.parts.length ? <ReservationBar key={bar.key}
      bar={bar} viewport={viewport} start={left - homeWidth + bar.left} scale={scale}
      home={home.internal_name} labels={labels} dayLabel={dayLabel} colors={colors}
      open={() => press(home.product_id, bar.day.date, bar.stay)} onKeyDown={event => keyDown(event, home.product_id, bar.day.date, bar.stay)}
      onBlur={() => blurStay(bar.stay.booking_id)} /> : null)}{bars?.crowds.map((crowd) => {
      const column = columns[Math.min(columns.length - 1, Math.floor(crowd.at / cellWidth))]!
      return <Crowd key={crowd.left} crowd={crowd} testID={`stays-more-${home.product_id}-${column.date}`} label={[home.internal_name, column.label, `+${crowd.count}`].join(', ')}
        open={stay => press(home.product_id, column.date, stay)} colors={colors} />
    })}</View>
  }, [columns, row.nights, bars, home, stays, today, selected, cellWidth, nightsStyle, colors, labels, press, drag, keyDown, left, viewport, homeWidth, scale, dayLabel, blurStay])
  return <View style={{ height: rowHeight, width: trackWidth, borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth }}>
    {dateStrip}
    <Animated.View style={[styles.pinned, pinnedTransform, { width: homeWidth, height: rowHeight, borderBottomColor: colors.border,
      borderBottomWidth: StyleSheet.hairlineWidth, backgroundColor: colors.background }]}>
      <Name testID={`calendar-home-${home.product_id}`} style={[styles.home, compact && styles.compactHome]} accessibilityLabel={home.internal_name} {...named}
        {...minimumId ? { 'aria-describedby': minimumId } : { accessibilityHint: homeMinimum }}>
        <View style={[styles.cover, compact && styles.compactCover, { backgroundColor: colors.border }]}>
          {home.photos[0] ? <Image source={{ uri: home.photos[0].url }} resizeMethod="resize" accessible={false} style={styles.coverImage} />
            : <Text style={[styles.coverInitial, { color: colors.text }]}>{home.internal_name.slice(0, 1).toUpperCase()}</Text>}
        </View>
        <View style={styles.homeText}>
          <Text numberOfLines={1} style={[styles.homeName, { color: picked ? colors.accent : colors.text }]}>{home.internal_name}</Text>
          {homeMinimum ? <Text nativeID={minimumId} numberOfLines={1} style={[styles.homeMinimum, { color: colors.secondary }]}>{homeMinimum}</Text> : null}
        </View>
      </Name>
    </Animated.View>
  </View>
})

const Calendar = memo(function Calendar({ host, document, scope, documentPath, first: firstDates, revision, refreshing, scopeError, retryScope, colorScheme, webRoute, route, views, activeView, actions, reload }: {
  host: DashboardHost; document: Document; scope: string; first?: HomeCalendarWindow; revision: number; refreshing: boolean;
  scopeError?: string; retryScope?: () => void; colorScheme?: Props['colorScheme']; webRoute?: string; route?: string; documentPath: string; views?: NonNullable<Props['views']>['choices']; activeView?: string; actions?: Props['actions']; reload?: Props['reload']
}) {
  const say = useMessage(undefined, host)
  const { viewport, presentation: p, labels, booking_search: bookingSearch } = document
  const systemScheme = useColorScheme()
  const theme = (colorScheme ?? systemScheme) === 'dark' ? 'dark' : 'light'
  const colors = inkOf(p.theme, theme)
  const routeSearch = webRoute === undefined ? undefined : new URL(webRoute, host.apiBaseUrl).searchParams.get('q') ?? ''
  const documentDay = webRoute === undefined ? undefined : new URL(documentPath, host.apiBaseUrl).searchParams.get('from')
  const address = route === undefined ? undefined : new URL(route, host.apiBaseUrl)
  // The home a link opens the calendar at.
  const openAt = address?.searchParams.get('product_id') ?? undefined
  const [restored] = useState(() => returnTo?.scope === scope && returnTo.openAt === openAt
    && (returnTo.documentPath === documentPath || returnTo.reveal && returnTo.reveal === documentDay)
    && (returnTo.reveal || routeSearch === returnTo.routeSearch || routeSearch === returnTo.search.trim()) ? returnTo : undefined)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    if (restored && returnTo === restored && (!webRoute || !restored.reveal || restored.reveal === documentDay)) returnTo = undefined
    return () => { mounted.current = false }
  }, [documentDay, restored, webRoute])
  const rowPosition = useRef(restored?.position.row)
  const [search, setSearch] = useState(() => restored?.search ?? routeSearch ?? document.search ?? '')
  const previousSearch = useRef(search)
  const searchQuery = search.trim()
  const [submittedSearch, setSubmittedSearch] = useState(searchQuery)
  const [showSearch, setShowSearch] = useState(false)
  // A query keeps its field: the host sees, edits and clears what they searched for, including after the calendar is read again.
  const searchOpen = showSearch || search.length > 0
  const openingResult = useRef(false)
  const committedSearch = useRef<{ to: string } | undefined>(undefined)
  const observedSearch = useRef({ route: webRoute, query: routeSearch })
  const [picker, setPicker] = useState(false)
  const [viewsOpen, setViewsOpen] = useState(false)
  const viewAnchor = useRef<React.ComponentRef<typeof View>>(null)
  const [pickerYear, setPickerYear] = useState(() => Number(document.today.slice(0, 4)))
  // The nights the panel beside the grid edits are its address's: a link or a reload draws them, and closing the panel leaves them drawn as they were before it opened.
  const editing = address?.pathname.includes('/calendar/nights') === true
  const routed = useMemo(() => {
    if (!editing || !address) return null
    const ids = parseCalendarEditorHomeIds(address.searchParams.get('product_ids'))
    if (!ids) return null
    // Separate dates are a list of [from, to) pairs, each drawn from its first night to its last.
    const listed = address.searchParams.get('ranges')
    const pairs = calendarNightRanges(address.searchParams)
    if (!pairs) return null
    const ranges = pairs.map(([from, to]) => [from, addLocalDays(to, -1)] as [string, string])
    return { ids, start: ranges[0]![0], end: ranges.at(-1)![1], ...(listed ? { ranges } : {}) }
  }, [editing, route])
  const routedKey = routed && JSON.stringify(routed)
  const [selected, select] = useState<Selected | null>(restored?.selected ?? routed)
  // Keep cell handlers stable when a selection changes. They read the committed selection when invoked.
  const selection = useRef(selected)
  useLayoutEffect(() => { selection.current = selected }, [selected])
  useEffect(() => {
    if (routed) select(current => current && Boolean(current.ranges) === Boolean(routed.ranges) && sameDates(current, routed) &&
      current.ids.length === routed.ids.length && current.ids.every((id, index) => id === routed.ids[index]) ? current : routed)
  }, [routedKey])
  const [actionError, setActionError] = useState('')
  const [searchWriteError, setSearchWriteError] = useState<{ to: string; message: string }>()
  useEffect(() => {
    if (routeSearch === undefined || webRoute === observedSearch.current.route) return
    const previous = observedSearch.current.query
    observedSearch.current = { route: webRoute, query: routeSearch }
    const wasLocal = committedSearch.current?.to === webRoute
    committedSearch.current = undefined
    setSearchWriteError(undefined)
    if (!wasLocal && routeSearch !== previous) setSearch(routeSearch)
  }, [routeSearch, webRoute])
  useEffect(() => {
    if (!webRoute || openingResult.current) return
    const url = new URL(webRoute, host.apiBaseUrl)
    if (!url.pathname.endsWith('/calendar') && !url.pathname.endsWith('/calendar/')) return
    if (searchQuery === routeSearch) return
    if (searchQuery) url.searchParams.set('q', searchQuery)
    else url.searchParams.delete('q')
    const to = url.pathname + url.search + url.hash
    if (to === webRoute || to === searchWriteError?.to) return
    const timer = setTimeout(async () => {
      if (openingResult.current || committedSearch.current) return
      const write = { to }
      committedSearch.current = write
      try {
        await host.openRoute({ to, presentation: 'page', replace: true })
      } catch (cause) {
        if (committedSearch.current === write) {
          committedSearch.current = undefined
          if (mounted.current && !openingResult.current) {
            setSearchWriteError({ to, message: say(cause) })
          }
        }
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [host, routeSearch, searchQuery, searchWriteError?.to, webRoute])
  const [layout, setLayout] = useState({ width: 0, height: 0 })
  // The opening browser grid uses the displayed frame's width. The live pane's initial width can
  // still include the browser's scrollbar gutter. Resizes use the live pane's onLayout as usual.
  const frame = useRef<React.ComponentRef<typeof View>>(null)
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return
    const box = frame.current as unknown as HTMLElement | null
    if (!box?.offsetHeight) return
    const opening = globalThis.document.getElementById(dashboardFrameId)
    const width = opening?.hasAttribute('data-calendar-frame') ? opening.clientWidth : box.offsetWidth
    if (width) setLayout({ width, height: box.offsetHeight })
  }, [])
  const { fontScale, scale: density } = useWindowDimensions()
  const { wide, cellWidth, homeWidth, bodyWidth, rowHeight, dayHeaderHeight } = allHomesGeometry(layout.width, fontScale, p)
  const nightsStyle = useMemo(() => nightStyles(cellWidth, rowHeight, colors), [cellWidth, rowHeight, colors])
  const dayCount = Math.max(1, Math.ceil(bodyWidth / cellWidth))
  // Empty track on either side lets the native scroller fling. It never determines API dates.
  const runway = Math.max(31, dayCount * 3)
  const [origin, setOrigin] = useState(() => addLocalDays(restored?.position.firstDay ?? viewport.anchor, -runway))
  // Keep the exact position for Back. React only needs an update when a date enters or leaves the viewport.
  const [column, setColumn] = useState(() => runway + (restored?.position.dayFraction ?? 0))
  const [scrolling, setScrolling] = useState(false)
  const [held, setHeld] = useState<{ start: number; end: number }>()
  const liveColumn = useRef(column)
  const [initialOffset] = useState(() => ({ x: column * cellWidth, y: 0 }))
  const [offset] = useState(() => new Animated.Value(initialOffset.x))
  const pinnedTransform = useMemo(() => ({ transform: [{ translateX: offset }] }), [offset])
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const list = useRef<FlatList<CalendarRow>>(null)
  const alignedCellWidth = useRef<number | null>(null)
  // An Animated.ScrollView detaches and reattaches the same scroller when its props change; only a new one starts unaligned.
  const attachedScroll = useRef<React.ComponentRef<typeof ScrollView> | null>(null)
  const setScroll = useCallback((next: React.ComponentRef<typeof ScrollView> | null) => {
    if (next && next !== attachedScroll.current) { attachedScroll.current = next; alignedCellWidth.current = null }
    scroll.current = next
  }, [])
  const pendingRow = useRef(restored?.position.row)
  const opened = useRef(restored?.openAt)
  const listSize = useRef({ viewport: 0, content: 0 })
  /** The list became shorter, or was measured for the first time, and the edited home has not been brought into it yet. */
  const revealEdited = useRef(false)
  const dragStart = useRef<GridPosition | null>(null)
  const dragged = useRef(false)
  const setList = useCallback((next: FlatList<CalendarRow> | null) => {
    if (!next && list.current) {
      pendingRow.current ??= rowPosition.current
      listSize.current = { viewport: 0, content: 0 }
      dragStart.current = null
      dragged.current = false
    }
    list.current = next
  }, [])
  const focused = useRef<GridPosition | undefined>(undefined)
  const stayFocus = useRef<{ bookingId: string; date: string } | undefined>(undefined)
  const selectionAnchor = useRef<GridPosition | undefined>(undefined)
  const todays = useRef(document.today_by_timezone)
  todays.current = document.today_by_timezone
  const homeToday = (row: CalendarRow) => homeCalendarToday(todays.current, row.home.timezone)
  // The calendar as it is without the panel: its own address, which Escape in the grid closes the panel to.
  const calendarTo = useMemo(() => {
    if (!editing) return undefined
    const url = new URL(address!)
    url.pathname = url.pathname.replace(/\/calendar\/nights.*$/, '/calendar')
    for (const name of NIGHTS_SELECTION) url.searchParams.delete(name)
    return url.pathname + url.search
  }, [editing, route])
  const trackOrigin = useRef(origin)
  const trackDays = runway * 2 + dayCount
  const width = homeWidth + cellWidth * trackDays
  const viewportColumns = bodyWidth / cellWidth
  const first = Math.floor(column)
  const count = Math.max(1, Math.ceil(column + viewportColumns) - first)
  const firstDay = useMemo(() => addLocalDays(origin, first), [origin, first])
  const window = useMemo(() => bodyWidth > 0 ? { from: firstDay, to: addLocalDays(firstDay, count) } : null, [bodyWidth, firstDay, count])
  const read = useCallback((path: string, signal: AbortSignal) => host.request(path, 'GET', undefined, signal), [host])
  const paged = Boolean(firstDates?.pagination) || new URLSearchParams(viewport.endpoint.split('?')[1]).get('view') === 'homes_page'
  const searchTogether = Platform.OS !== 'web' && paged
  const searchPending = searchTogether && searchQuery !== '' && searchQuery !== submittedSearch
  // Read the visible dates after scrolling settles.
  const data = useHomeCalendar({ scope, operation: viewport, todayByTimezone: document.today_by_timezone, viewport: refreshing || scrolling || searchPending ? null : window, read, say, revision, first: firstDates, search: searchQuery, initialSearch: document.search ?? '' })
  const gridLoading = searchPending || data.loading
  // Dates read again on a pull or a refresh. A failed read is the grid's to show.
  const { reread, rereadHome } = data
  // The document carries the first page's opening dates: the ones on screen are read with it, and the pull ends once both are drawn.
  const [pull, setPull] = useState<'document' | 'grid'>()
  const drawn = useRef({ window, pages: data.pages })
  drawn.current = { window, pages: data.pages }
  const pulled = () => {
    setPull('document')
    if (window) reread(window)
    void reload!().then(() => startTransition(() => setPull('grid')))
  }
  const gridRead = !scrolling && !data.rereading && !gridLoading
  useEffect(() => { if (pull === 'grid' && gridRead) setPull(undefined) }, [pull, gridRead])
  const { subscribeRefresh } = host
  useEffect(() => subscribeRefresh((reason) => { if (typeof reason === 'object') rereadHome(reason.home) }), [subscribeRefresh, rereadHome])
  useEffect(() => reload && subscribeRefresh((reason) => {
    if (typeof reason === 'object') return
    const { window: dates, pages } = drawn.current
    if (dates && firstDates && (pages > 1 || dates.from < firstDates.from || dates.to > firstDates.to)) reread(dates)
  }), [reload, subscribeRefresh, reread, firstDates])
  const rows = useMemo(() => {
    const term = search.trim().toLocaleLowerCase(document.locale)
    return term && !paged ? data.rows.filter(({ home }) => [home.internal_name, home.name, home.address?.address, home.address?.city].join(' ').toLocaleLowerCase(document.locale).includes(term)) : data.rows
  }, [data.rows, search, document.locale, paged])
  const selectedRows = selected ? data.rows.filter(row => selected.ids.includes(row.home.product_id) && row.night_editor) : []
  const gap = selected?.ids.length === 1 ? selectedRows[0]?.nights.get(selected.start)?.minimum_gap : undefined
  const selectedGap = gap && selected && selected.end < gap.to ? gap : undefined
  // The selection the panel beside the grid already shows needs no Edit; another one made while it is open replaces it.
  const shown = editing && selected !== null && routed !== null && sameDates(routed, selected)
    && address!.searchParams.get('product_ids') === JSON.stringify(selectedRows.map(row => row.home.product_id))
  const format = useMemo(() => allHomesDateLabels(document.locale), [document.locale])
  // A selection in words, as Places names one: its days, the home or how many, and how many nights.
  const selectionLabel = ({ ids, start, end, ranges }: Selected) => {
    const length = (ranges ?? [[start, end]]).reduce((total, [first, last]) => total + Math.round((Date.parse(last) - Date.parse(first)) / 86_400_000) + 1, 0)
    const day = (date: string) => format.short.format(Date.parse(date))
    const scope = ids.length === 1 ? data.rows.find(row => row.home.product_id === ids[0])?.home.internal_name : labels.selected?.replace('{value_1}', String(ids.length))
    const count = length === 1 ? labels.one_night : labels.nights?.replace('{value_1}', String(length))
    return [(ranges ?? [[start, end]]).map(([first, last]) => first === last ? day(first) : `${day(first)} – ${day(last)}`).join(', '), scope, count].filter(Boolean).join(' · ')
  }
  // The header marks the document's today, or the reader's device date when the page was read without their zone.
  const { today } = document
  // Keep the iOS touch target mounted until lift, even when it moves under the pinned home column.
  const end = first + count
  const renderStart = held ? Math.min(held.start, first) : first
  const renderEnd = held ? Math.max(held.end, end) : end
  const columns = useMemo(() => allHomesColumns(addLocalDays(origin, renderStart), renderEnd - renderStart, format, today), [origin, renderStart, renderEnd, format, today])
  const left = homeWidth + renderStart * cellWidth
  // A stay moved partway through is drawn as its parts on each home it was at; every other stay as itself.
  // Each part carries its own reservation, so a part draws and opens whether or not the home the guest is at now is loaded.
  const stays = useMemo(() => {
    const moved = new Set([...data.segments.values()].map(part => part.booking_id))
    const parts: StayParts = new Map()
    for (const stay of [...[...data.bookings.values()].filter(stay => !moved.has(stay.booking_id)), ...data.segments.values()]) {
      parts.set(stay.booking_id, [...parts.get(stay.booking_id) ?? [], stay])
    }
    return parts
  }, [data.bookings, data.segments])
  const displayed = useRef({ rows, stays, inventory: data.rows })
  useLayoutEffect(() => { displayed.current = { rows, stays, inventory: data.rows } }, [rows, stays, data.rows])
  // Lanes come from every stay read, so a bar keeps its own while the one it shares nights with is scrolled away.
  const lanes = useMemo(() => stayLanes([...stays.values()].flat()), [stays])
  const bars = useMemo(() => staysInView([...stays.values()].flat(), lanes, columns, cellWidth, rowHeight), [stays, lanes, columns, cellWidth, rowHeight])

  const jump = useCallback((day: string, fraction = 0) => {
    setScrolling(false)
    liveColumn.current = runway + fraction
    trackOrigin.current = addLocalDays(day, -runway)
    setOrigin(trackOrigin.current)
    setColumn(liveColumn.current)
    alignedCellWidth.current = scroll.current ? cellWidth : null
    if (scroll.current) {
      const x = liveColumn.current * cellWidth
      scroll.current.scrollTo({ x, animated: false })
      offset.setValue(x)
    }
  }, [runway, cellWidth, offset])
  const align = useCallback(() => {
    if (alignedCellWidth.current === cellWidth || !scroll.current) return
    alignedCellWidth.current = cellWidth
    const x = liveColumn.current * cellWidth
    scroll.current.scrollTo({ x, animated: false })
    offset.setValue(x)
  }, [cellWidth, offset])
  // A change of the device's display size keeps the scroller's position in pixels, so its position in points moves with no scroll event: put
  // the grid, and the home names pinned to it, back on the date.
  const drawnDensity = useRef(density)
  useEffect(() => {
    if (drawnDensity.current === density) return
    drawnDensity.current = density
    alignedCellWidth.current = null
    align()
  }, [density, align])
  const hasGridFrame = layout.width > 0 && layout.height > 0
  const hasVisibleRows = hasGridFrame && rows.length > 0
  // The editor takes its width from the grid: the first selected night is scrolled back into view when it, or the grid's width, changes.
  const editedNight = editing ? selected?.start : undefined
  useEffect(() => {
    if (!editedNight || !hasGridFrame) return
    const night = calendarDayOffset(trackOrigin.current, editedNight)
    const last = night + 1 - viewportColumns
    if (liveColumn.current <= night && liveColumn.current >= last) return
    const at = liveColumn.current > night ? night : last
    jump(addLocalDays(trackOrigin.current, Math.floor(at)), at - Math.floor(at))
  }, [editedNight, hasGridFrame, viewportColumns, jump])
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { x: offset } } }], {
    useNativeDriver: Platform.OS !== 'web',
    listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (alignedCellWidth.current !== cellWidth) return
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
    setScrolling(false)
    if (alignedCellWidth.current !== cellWidth) return
    const next = Math.max(0, event.nativeEvent.contentOffset.x) / cellWidth
    const index = Math.floor(next)
    if (index < dayCount || index + 2 * dayCount > trackDays) jump(addLocalDays(trackOrigin.current, index), next - index)
    else if (Platform.OS === 'ios') {
      liveColumn.current = next
      setColumn(next)
    }
  }
  const rememberRow = useCallback((offset: number, maxOffset: number) => {
    const y = Math.min(maxOffset, Math.max(0, offset))
    const index = Math.floor(y / rowHeight)
    const home = rows[index]?.home.product_id
    rowPosition.current = home ? { home, fraction: y / rowHeight - index, atEnd: maxOffset > 0 && maxOffset - y <= 1 } : undefined
  }, [rows, rowHeight])
  const onRowScroll = useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentSize, contentOffset } = nativeEvent
    // A resize can issue scroll events before the new list layout is measured.
    if (pendingRow.current || layoutMeasurement.height <= 0 || Math.abs(layoutMeasurement.height - listSize.current.viewport) > 1) return
    rememberRow(contentOffset.y, Math.max(0, contentSize.height - layoutMeasurement.height))
  }, [rememberRow])
  const restoreRow = useCallback(() => {
    const anchor = pendingRow.current
    const { viewport, content } = listSize.current
    if (!anchor || !list.current || viewport <= 0 || content <= 0) return
    const index = rows.findIndex(row => row.home.product_id === anchor.home)
    if (index < 0 && data.hasMore) return
    if (content + 1 < rows.length * rowHeight) return
    pendingRow.current = undefined
    const maxOffset = Math.max(0, content - viewport)
    // Keep the last homes in view when the selection footer changes the viewport height.
    const y = index < 0 ? 0 : anchor.atEnd ? maxOffset : Math.min(maxOffset, (index + anchor.fraction) * rowHeight)
    list.current.scrollToOffset({ offset: y, animated: false })
    rememberRow(y, maxOffset)
  }, [data.hasMore, rememberRow, rows, rowHeight])
  useEffect(() => {
    if (opened.current !== openAt) {
      opened.current = openAt
      if (openAt) pendingRow.current = { home: openAt, fraction: 0, atEnd: false }
    }
    const pending = pendingRow.current
    if (pending && data.hasMore && !rows.some(row => row.home.product_id === pending.home)) data.more()
    else restoreRow()
  }, [data.hasMore, data.more, openAt, restoreRow, rows])
  const resizeRows = useCallback((axis: 'viewport' | 'content', size: number) => {
    const measurement = listSize.current
    if (size <= 0 || measurement[axis] === size) return
    if (axis === 'viewport' && measurement.viewport > 0 && !pendingRow.current) pendingRow.current = rowPosition.current
    if (axis === 'viewport' && (!measurement.viewport || size < measurement.viewport)) revealEdited.current = editing
    measurement[axis] = size
    restoreRow()
    // On a phone the sheet over the grid takes its height from it, so the home whose nights it edits is brought back above it, once: homes read later leave the list where the host scrolled it.
    const index = editing && selected ? rows.findIndex(row => row.home.product_id === selected.ids[0]) : -1
    const { viewport, content } = measurement
    if (!revealEdited.current || index < 0 || pendingRow.current || viewport <= 0 || content + 1 < rows.length * rowHeight) return
    revealEdited.current = false
    const at = rowPosition.current
    const y = at ? (rows.findIndex(row => row.home.product_id === at.home) + at.fraction) * rowHeight : 0
    const shownAt = Math.max((index + 1) * rowHeight - viewport, Math.min(y, index * rowHeight))
    if (shownAt === y) return
    list.current!.scrollToOffset({ offset: shownAt, animated: false })
    rememberRow(shownAt, Math.max(0, content - viewport))
  }, [editing, rememberRow, restoreRow, rowHeight, rows, selected])
  const open = useCallback(async (to: string, query?: Record<string, string>, reveal?: GridPosition, pendingDocument?: HostRoute['pendingDocument']) => {
    if (reveal && openingResult.current) return
    if (reveal) openingResult.current = true
    const index = Math.floor(liveColumn.current)
    const position: Position = reveal ? {
      firstDay: reveal.date, dayFraction: 0, row: { home: reveal.home, fraction: 0, atEnd: false },
    } : {
      firstDay: addLocalDays(trackOrigin.current, index), dayFraction: liveColumn.current - index, row: pendingRow.current ?? rowPosition.current,
    }
    const saved = { scope, documentPath, openAt, position, selected: reveal ? null : selection.current, search: reveal ? '' : search, routeSearch, reveal: reveal?.date }
    returnTo = saved
    setActionError('')
    try {
      const url = new URL(to, host.apiBaseUrl)
      for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value)
      if (route) {
        // The reservation carries this calendar's address, so closing it returns to this calendar.
        const calendar = new URL(route, host.apiBaseUrl)
        if (calendarOpensReservation(url, calendar)) {
          if (reveal && webRoute) {
            calendar.searchParams.delete('q')
            calendar.searchParams.delete('from')
            calendar.searchParams.delete('offset')
            calendar.searchParams.set('date', reveal.date)
            calendar.searchParams.set('month', reveal.date.slice(0, 7))
            // The browser history entry under the reservation reveals the matching stay.
            await host.openRoute({ to: calendar.pathname + calendar.search, presentation: 'page', replace: true })
          }
          url.search = calendar.search
        }
      }
      await host.openRoute({ to: url.pathname + url.search, presentation: 'page', pendingDocument })
      if (reveal && Platform.OS !== 'web' && mounted.current) {
        previousSearch.current = ''
        pendingRow.current = rowPosition.current = position.row
        setSubmittedSearch('')
        setSearch('')
        setShowSearch(false)
        select(null)
        jump(reveal.date)
      }
    } catch (cause) {
      if (returnTo === saved) returnTo = undefined
      if (mounted.current) setActionError(say(cause))
    } finally {
      if (reveal) openingResult.current = false
    }
  }, [documentPath, host, jump, openAt, route, routeSearch, scope, search, webRoute])
  // Opening a sheet changes the route. Keep the grid's cell handlers stable as it opens.
  // On the web a home's settings keep the calendar's dates, as Settings does, so closing them returns to the same nights.
  const linkHomeSettings = Boolean(webRoute)
  const homeTo = useCallback((row: CalendarRow) => row.to && linkHomeSettings ? calendarHomeTo(row.to, document.settings_to) : row.to, [linkHomeSettings, document.settings_to])
  const gridRoutes = useRef({ open, homeTo, calendarTo, dismiss: host.dismiss, say })
  useLayoutEffect(() => { gridRoutes.current = { open, homeTo, calendarTo, dismiss: host.dismiss, say } }, [open, homeTo, calendarTo, host.dismiss, say])
  const selectRange = useCallback((anchor: GridPosition, target: GridPosition) => {
    const { rows } = displayed.current
    const first = rows.findIndex(row => row.home.product_id === anchor.home)
    const last = rows.findIndex(row => row.home.product_id === target.home)
    if (first < 0 || last < 0) return false
    const group = rows.slice(Math.min(first, last), Math.max(first, last) + 1)
    if (group.some(row => !row.night_editor)) return false
    const [start, end] = anchor.date < target.date ? [anchor.date, target.date] : [target.date, anchor.date]
    if (group.some(row => start < homeToday(row))) return false
    select({ ids: group.map(row => row.home.product_id), start, end })
    return true
  }, [])
  const drag = useCallback((phase: 'start' | 'extend', home: string, day: string) => {
    const target = { home, date: day }
    if (phase === 'start') {
      dragged.current = false
      const row = displayed.current.rows.find(row => row.home.product_id === home)
      const night = row?.nights.get(day)
      dragStart.current = row && night && calendarNightSelects(night, Boolean(row.night_editor), homeToday(row)) ? target : null
      return
    }
    const anchor = dragStart.current
    if (!anchor || (anchor.date === day && anchor.home === target.home)) return
    if (selectRange(anchor, target)) dragged.current = true
  }, [selectRange])
  const selectNight = useCallback((id: string, day: string) => {
    const selected = selection.current
    selectionAnchor.current = undefined
    if (selected?.ids.includes(id)) {
      const [start, end] = day < selected.start ? [day, selected.start] : [selected.start, day]
      // A selected home may be hidden by the filter and still needs to accept the earlier night.
      const { inventory } = displayed.current
      if (start < selected.start && !selected.ids.every(id => inventory.some(row => row.home.product_id === id && start >= homeToday(row)))) return
      select({ ids: selected.ids, start, end })
    } else select({ ids: [id], start: day, end: day })
  }, [])
  const press = useCallback((id: string, day?: string, stay?: CalendarStay) => {
    const { open, homeTo } = gridRoutes.current
    selectionAnchor.current = undefined
    const row = displayed.current.rows.find(row => row.home.product_id === id)
    if (!row) return
    const selected = selection.current
    if (!day) {
      if (!selected) { const to = homeTo(row); if (to) void open(to); return }
      const picked = selected.ids.includes(id)
      if (!picked && (!row.night_editor || selected.start < homeToday(row))) return
      const ids = picked ? selected.ids.filter(entry => entry !== id) : [...selected.ids, id]
      select(ids.length ? { ...selected, ids } : null)
      return
    }
    if (stay) {
      if (stay.to) void open(stay.to)
      return
    }
    if (dragged.current) { dragged.current = false; return }
    const night = row.nights.get(day)
    if (night && calendarNightSelects(night, Boolean(row.night_editor), homeToday(row))) selectNight(id, day)
  }, [selectNight])
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || !hasGridFrame) return
    // React Native Web ignores contentOffset. Place the first dates before handing over.
    align()
    if (!hasVisibleRows) return
    const replace = () => {
      const night = takeCalendarFrameNight()
      if (night) {
        const row = displayed.current.rows.find(row => row.home.product_id === night.home)
        const live = row?.nights.get(night.date)
        if (row?.night_editor && live && calendarNightSelects(live, true, homeToday(row))) selectNight(night.home, night.date)
      }
      finishDashboardFrame('calendar')
    }
    const frame = globalThis.document.getElementById(dashboardFrameId)
    if (!frame?.hasAttribute('data-calendar-pressing')) { replace(); return }
    // Keep the native link or button under the pointer until it can receive its click.
    frame.addEventListener(calendarFramePressEnd, replace, { once: true })
    return () => frame.removeEventListener(calendarFramePressEnd, replace)
  }, [align, hasGridFrame, hasVisibleRows, selectNight])
  // Keyboard handlers read the current dates, so scrolling does not change the props of every cell.
  const visibleWindow = useRef(window)
  visibleWindow.current = window
  const focusCell = useCallback(() => {
    const target = focused.current
    const window = visibleWindow.current
    if (!target || !window || target.date < window.from || target.date >= window.to) return
    const { rows, stays } = displayed.current
    const row = rows.find(entry => entry.home.product_id === target.home)
    const night = row?.nights.get(target.date)
    if (!night) return
    const bookingId = night.booking_id && stayAt(stays, night.booking_id, target.home, target.date) ? night.booking_id : undefined
    const id = bookingId ? 'stay-' + bookingId : nightId(target.home, target.date)
    const element = globalThis.document?.getElementById(id)
    element?.focus({ preventScroll: true })
    if (element && element === globalThis.document?.activeElement) {
      stayFocus.current = bookingId ? { bookingId, date: target.date } : undefined
      focused.current = undefined
    }
  }, [])
  useEffect(() => { focusCell() }, [focusCell, window, rows, stays])
  // Focus returns to the grid when the panel closes, at the selection's first night.
  const wasEditing = useRef(editing)
  useEffect(() => {
    if (wasEditing.current && !editing && Platform.OS === 'web' && selected) { focused.current = { home: selected.ids[0]!, date: selected.start }; requestAnimationFrame(focusCell) }
    wasEditing.current = editing
  }, [editing])
  const blurStay = useCallback((bookingId: string) => {
    if (stayFocus.current?.bookingId === bookingId) stayFocus.current = undefined
  }, [])
  const keyDown = useCallback((event: GridKeyEvent, home: string, day: string, stay?: CalendarStay) => {
    const { key, shiftKey } = event.nativeEvent
    // Escape in a dialog over the grid closes that dialog, not the panel or the selection under it.
    if (key === 'Escape' && dialogOpen()) return
    if (!shiftKey || key === 'Escape' || key === 'Tab') selectionAnchor.current = undefined
    if (key === 'Tab' || key === 'Escape') focused.current = undefined
    // Escape closes the panel when one is open, and otherwise clears the selection.
    if (key === 'Escape') {
      const { calendarTo, dismiss, say } = gridRoutes.current
      if (calendarTo) void dismiss(calendarTo).catch((cause: unknown) => setActionError(say(cause)))
      else select(null)
      return
    }
    const directions: Record<string, [number, number]> = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }
    const direction = directions[key]
    if (!direction) return
    event.preventDefault()
    const { rows } = displayed.current
    const active = rows.findIndex(row => row.home.product_id === home)
    if (active < 0) return
    const index = Math.max(0, Math.min(rows.length - 1, active + direction[0]))
    const next = rows[index]!
    const reservationFocus = stayFocus.current
    const currentDate = reservationFocus && reservationFocus.bookingId === stay?.booking_id ? reservationFocus.date : day
    let date = currentDate
    if (direction[1]) date = stay && direction[1] > 0 ? stay.check_out_date : addLocalDays(day, direction[1])
    const target = { home: next.home.product_id, date }
    if (shiftKey) {
      const anchor = selectionAnchor.current ?? { home, date: currentDate }
      if (selectRange(anchor, target)) selectionAnchor.current = anchor
    }
    focused.current = target
    const window = visibleWindow.current
    if (window && (date < window.from || date >= window.to)) jump(date)
    if (direction[0]) list.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 })
    requestAnimationFrame(focusCell)
  }, [focusCell, jump, selectRange])
  const rowLayout = useCallback((_: ArrayLike<CalendarRow> | null | undefined, index: number) =>
    ({ length: rowHeight, offset: rowHeight * index, index }), [rowHeight])
  const layoutRows = useCallback(({ nativeEvent: { layout: box } }: LayoutChangeEvent) => {
    resizeRows('viewport', box.height)
  }, [resizeRows])
  const updateRows = useCallback((_: number, height: number) => {
    resizeRows('content', height)
    focusCell()
  }, [resizeRows, focusCell])
  const dayLabel = useCallback((date: string) => format.bookingDay.format(Date.parse(date)), [format])
  const renderRow = useCallback<ListRenderItem<CalendarRow>>(({ item }) => (
    <HomeRow row={item} to={selected?.start ? undefined : homeTo(item)} columns={columns} stays={stays} bars={bars.get(item.home.product_id)} left={left}
      homeWidth={homeWidth} bodyWidth={bodyWidth} scale={Math.max(1, fontScale)} cellWidth={cellWidth} rowHeight={rowHeight} trackWidth={width}
      today={homeCalendarToday(document.today_by_timezone, item.home.timezone)} compact={!wide} dayLabel={dayLabel} offset={offset} pinnedTransform={pinnedTransform} colors={colors} nightsStyle={nightsStyle} labels={labels} selected={selected?.ids.includes(item.home.product_id) ? selected : null} selectionStart={selected?.start}
      press={press} drag={drag} keyDown={keyDown} blurStay={blurStay} />
  ), [homeTo, columns, stays, bars, left, homeWidth, bodyWidth, fontScale, cellWidth, rowHeight, width, wide, dayLabel, offset, pinnedTransform, colors, nightsStyle, labels, selected, press, drag, keyDown, blurStay, document.today_by_timezone])
  const monthDate = new Date(firstDay + 'T00:00:00Z')
  const controlSize = p.filter_control_height
  const addStay = !refreshing && document.add_stay_to
  // Another view opens at the month the grid has scrolled to.
  const viewChoices = views?.map(view => {
    if (!view.to || view.value === activeView) return { id: view.value, label: view.label, icon: view.icon }
    const to = new URL(view.to, host.apiBaseUrl)
    to.searchParams.set('month', firstDay.slice(0, 7))
    if (to.searchParams.has('from')) to.searchParams.set('from', firstDay)
    return { id: view.value, label: view.label, icon: view.icon, to: to.pathname + to.search }
  })
  // The booking search stays mounted while the calendar's document is read again; its results are replaced when the new read lands.
  const searchingBookings = Boolean(searchQuery)
  const bookingOnly = searchingBookings && !refreshing && !gridLoading && !data.error && !rows.length
  const updateSearch = (text: string) => {
    if (text.trim() !== searchQuery) setSearchWriteError(undefined)
    if (!text.trim()) setSubmittedSearch('')
    setSearch(text)
  }
  const finishDrag = () => { dragStart.current = null }
  useEffect(() => {
    if (previousSearch.current === search) return
    previousSearch.current = search
    focused.current = undefined
    selectionAnchor.current = undefined
    rowPosition.current = pendingRow.current = undefined
    list.current?.scrollToOffset({ offset: 0, animated: false })
  }, [search])
  const dismissPicker = () => setPicker(false)
  function pickDate(day: string) {
    dismissPicker()
    if (paged && day !== firstDay) {
      pendingRow.current = rowPosition.current = undefined
      list.current?.scrollToOffset({ offset: 0, animated: false })
      data.start()
    }
    jump(day)
  }
  const monthPickerStart = String(pickerYear).padStart(4, '0')
  const dateControls = <View style={styles.dateControls}>
    <Control label={labels.previous} icon={ChevronLeft} colors={colors} size={controlSize} action={() => pickDate(addLocalDays(firstDay, -dayCount))} />
    <Control label={labels.today} colors={colors} size={controlSize} action={() => pickDate(today)} />
    <Control label={labels.next} icon={ChevronRight} colors={colors} size={controlSize} action={() => pickDate(addLocalDays(firstDay, dayCount))} />
  </View>
  function editNights(to: string, nights: Selected) {
    // Keep the visible grid's query, replacing the editor's selection with the dates being opened.
    const calendar = Object.fromEntries([...(address?.searchParams ?? [])].filter(([name]) => !(NIGHTS_SELECTION as readonly string[]).includes(name)))
    const gridFrom = !editing ? address?.searchParams.get('from') : null
    if (gridFrom && !calendar.date) calendar.date = gridFrom
    const dates: Record<string, string> = nights.ranges ? { ranges: JSON.stringify(nights.ranges.map(([start, end]) => [start, addLocalDays(end, 1)])) } : { from: nights.start, to: addLocalDays(nights.end, 1) }
    const pending = to === selectedRows[0]?.night_editor?.to ? nightSheetPreview(
      (nights.ranges ?? [[nights.start, nights.end]]).map(([start, end]) => formatCalendarRange(start!, end!, document.locale, today)).join(', ')) : undefined
    void open(to, { ...calendar, ...dates, product_ids: JSON.stringify(selectedRows.map(row => row.home.product_id)) }, undefined, pending)
  }

  return <View style={[styles.screen, { backgroundColor: colors.background }]}
    onPointerDown={() => { focused.current = undefined; selectionAnchor.current = undefined }}
    onPointerUp={finishDrag} onPointerCancel={finishDrag} onPointerLeave={finishDrag}>
    <View style={styles.header}>
      <View style={styles.headerLine}>
          <View style={styles.period}>
            <Pressable accessibilityRole="button" accessibilityLabel={format.month.format(monthDate)}
              accessibilityState={{ expanded: picker }} style={[styles.monthButton, { minHeight: controlSize }]}
              onPress={() => { setPickerYear(monthDate.getUTCFullYear()); setPicker(true) }}>
              <Text numberOfLines={1} style={[styles.month, { color: colors.text }]}>
                {(wide ? format.month : format.compactMonth).format(monthDate)}
              </Text>
              <ChevronDown size={16} color={colors.text} />
            </Pressable>
            {wide && dateControls}
          </View>
          <View style={styles.headerActions}>
            {/* The calendar's actions are the same set in the same order in every view: view, add, settings, search. */}
            {viewChoices ? <View ref={viewAnchor}><RoundButton label={labels.view} icon={List} ink={colors} disabled={refreshing} selected={viewsOpen} onPress={() => setViewsOpen(true)} /></View> : null}
            {addStay && <RoundButton label={labels.add_stay} icon={Plus} ink={colors} onPress={() => { void open(addStay) }} />}
            {actions?.map(({ id, label, icon, to }) => to && icon ? <RoundButton key={id} testID={`catalog-${id}`} label={label} icon={icon} ink={colors} onPress={() => { void open(to) }} /> : null)}
            {!refreshing && document.settings_to && <RoundButton label={p.settings_label} icon={Settings} ink={colors} onPress={() => { void open(document.settings_to!) }} />}
            <RoundButton label={bookingSearch.label} icon={Search} ink={colors} selected={searchOpen} onPress={() => {
              if (searchOpen) updateSearch('')
              setShowSearch(!searchOpen)
            }} />
          </View>
      </View>
      {!wide && <View style={styles.compactDates}>{dateControls}</View>}
      {viewChoices ? <AnchoredMenu anchor={viewAnchor} open={viewsOpen} close={() => setViewsOpen(false)} ink={colors} testID="calendar-view-menu" choices={viewChoices} choose={choice => {
        setViewsOpen(false)
        if (choice.to) void host.openRoute({ to: choice.to, presentation: 'page', replace: true })
      }} /> : null}
      {searchOpen && <View style={styles.search}><SearchField label={bookingSearch.label} value={search} setValue={updateSearch} ink={colors} maxLength={200} autoFocus
      close={search.length > 0 ? { label: labels.close, action: () => updateSearch('') } : undefined} /></View>}
    </View>
    <Modal visible={picker} transparent animationType="fade" presentationStyle="overFullScreen"
      accessibilityLabel={labels.month} onRequestClose={dismissPicker}>{picker ? <>
      <View style={styles.pickerBackdrop}>
        <Backdrop onPress={dismissPicker} color={colors.scrim} />
        <View accessibilityViewIsModal onAccessibilityEscape={dismissPicker} style={[styles.picker, { backgroundColor: colors.card }]}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.pickerContent}>
            <View style={styles.pickerHeading}>
              <Text accessibilityRole="header" style={[styles.month, { color: colors.text }]}>{labels.month}</Text>
              <Control label={labels.close} icon={X} colors={colors} size={controlSize} action={dismissPicker} />
            </View>
            <View style={styles.pickerHeading}>
              <Control label={labels.previous_year} icon={ChevronLeft} colors={colors} disabled={pickerYear <= 2} action={() => setPickerYear(year => year - 1)} />
              <Text style={[styles.month, { color: colors.text }]}>
                {format.year.format(new Date(monthPickerStart + '-01-01T00:00:00Z'))}
              </Text>
              <Control label={labels.next_year} icon={ChevronRight} colors={colors} disabled={pickerYear >= 9998} action={() => setPickerYear(year => year + 1)} />
            </View>
            <View style={styles.pickerMonths}>
              {Array.from({ length: 12 }, (_, index) => {
                const day = monthPickerStart + '-' + String(index + 1).padStart(2, '0') + '-01'
                const date = new Date(day + 'T00:00:00Z')
                const active = firstDay.slice(0, 7) === day.slice(0, 7)
                return <View key={day} style={styles.pickerMonth}>
                  <Control label={format.monthBoundary.format(date)} colors={colors} size={controlSize} selected={active} action={() => pickDate(day)} />
                </View>
              })}
            </View>
          </ScrollView>
        </View>
      </View>
    </> : null}</Modal>
    {(scopeError || data.error || actionError || searchWriteError) && <View style={styles.notice}>
      <Text accessibilityRole="alert" style={{ color: colors.text }}>{scopeError || data.error || actionError || searchWriteError?.message}</Text>
      {(scopeError || data.error) && <Control label={labels.retry} colors={colors} action={scopeError && retryScope ? retryScope : data.reload} />}
    </View>}
    {searchingBookings && <BookingSearch key={JSON.stringify([bookingSearch.endpoint, document.locale, searchQuery])}
      query={searchQuery} revision={revision} operation={bookingSearch} colors={colors} read={read} retry={labels.retry}
      onSearch={searchTogether ? setSubmittedSearch : undefined}
      fill={bookingOnly} inventoryLoading={gridLoading} dayLabel={day => format.bookingDay.format(new Date(day + 'T00:00:00Z'))}
      open={booking => { if (booking.to) void open(booking.to, undefined, { home: booking.product_id, date: booking.day }) }} />}
    <View ref={frame} style={bookingOnly ? styles.collapsedCalendar : styles.screen} onLayout={({ nativeEvent: { layout: box } }) => {
      if (box.width !== layout.width || box.height !== layout.height) {
        setScrolling(false)
        setHeld(undefined)
        setColumn(liveColumn.current)
        setLayout({ width: box.width, height: box.height })
      }
    }}>
      {hasGridFrame && <Animated.ScrollView ref={setScroll} testID="all-homes-date-scroll" horizontal directionalLockEnabled nestedScrollEnabled
        style={styles.screen} scrollEventThrottle={16} showsHorizontalScrollIndicator={false}
        contentOffset={initialOffset} onContentSizeChange={Platform.OS === 'web' ? undefined : align}
        onScroll={onScroll}
        {...Platform.OS === 'ios' && {
          onTouchStart: () => setHeld({ start: first, end }),
          onTouchEnd: event => { if (!event.nativeEvent.touches.length) setHeld(undefined) },
          onTouchCancel: () => setHeld(undefined),
        }}
        onScrollBeginDrag={() => setScrolling(Platform.OS === 'ios')} onMomentumScrollBegin={() => setScrolling(true)}
        onMomentumScrollEnd={settle} onScrollEndDrag={settle}>
        <View style={{ width, height: layout.height }}>
          <View style={[styles.dateHeader, {
            height: dayHeaderHeight, borderColor: colors.border,
            borderTopWidth: wide ? StyleSheet.hairlineWidth : 0,
          }]}>
            <View style={[styles.cells, styles.dateColumns, { left }]}>
              {columns.map(col => {
                return <View key={col.date} testID={`calendar-day-${col.date}`} accessible accessibilityLabel={col.today ? col.label + ', ' + labels.today : col.label}
                  style={[styles.day, { width: cellWidth, borderColor: colors.border }]}>
                  {col.today && <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.today_fill }]} />}
                  <Text numberOfLines={1} style={[styles.weekday, { color: colors.secondary }]}>{col.weekday}</Text>
                  <Text numberOfLines={1} style={[styles.dayNumber, { color: colors.text }]}>{col.day}</Text>
                </View>
              })}
            </View>
            <Animated.View accessible accessibilityLabel={p.title} style={[styles.pinned, pinnedTransform, {
              width: homeWidth, backgroundColor: colors.background,
            }]} />
          </View>
          {rows.length > 0 && <FlatList ref={setList} data={rows} testID="all-homes-grid" nestedScrollEnabled refreshControl={reload && pullControl(pull !== undefined, pulled, undefined)}
            getItemLayout={rowLayout}
            initialNumToRender={Math.max(1, Math.ceil(layout.height / rowHeight))}
            windowSize={3} keyExtractor={homeKey} onScroll={onRowScroll} scrollEventThrottle={16}
            onEndReached={data.hasMore ? data.more : undefined} onEndReachedThreshold={0.5}
            ListFooterComponent={data.moreError ? <FailureCard origin={host.apiBaseUrl} ink={inkOf(dashboardPresentation, theme)} failure={{
              title: labels.load_error, message: labels.load_error, image: labels.empty_image!, retry_label: labels.retry, retry: data.reload,
            }} /> : data.loadingMore ? <ActivityIndicator accessibilityLabel={labels.loading} /> : undefined}
            onLayout={layoutRows}
            onContentSizeChange={updateRows} renderItem={renderRow}
          />}
        </View>
      </Animated.ScrollView>}
      {pull && <ActivityIndicator accessibilityLabel={labels.loading} color={colors.secondary} style={[styles.pulled, { top: dayHeaderHeight }]} />}
      {!bookingOnly && !rows.length && !scopeError && !data.error && <View style={styles.overlay} pointerEvents="box-none">
        {refreshing || gridLoading || !layout.width ? <ActivityIndicator accessibilityLabel={labels.loading} />
          : <EmptyPanel title={search && labels.no_match ? labels.no_match.replace('{value_1}', search) : labels.empty} illustration={labels.empty_image} ink={colors} />}
        {!search && !refreshing && !gridLoading && document.airbnb_setup && <Control colors={colors} label={document.airbnb_setup.label} action={() => { void open(document.airbnb_setup!.to) }} />}
      </View>}
    </View>
    {selected && !shown && (refreshing || !window || gridLoading || selectedRows.length > 0) && <View style={[styles.selectionFooter, { borderColor: colors.border }]}>
      <View>
        <Text style={{ color: colors.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{selectionLabel(selected)}</Text>
        {selectedRows.length !== selected.ids.length && labels.cannot_edit ? <Text style={{ color: colors.secondary, fontSize: 12, lineHeight: 16 }}>{labels.cannot_edit}</Text> : null}
        {selectedGap ? <Text style={{ color: colors.text, fontSize: 12, lineHeight: 16 }}>{selectedGap.detail}</Text> : null}
      </View>
      <View style={[styles.selectionActions, wide && styles.wideSelectionActions]}>
        {labels.select_nights_by_dates ? <Button label={labels.select_nights_by_dates} ink={colors} disabled={selectedRows.length !== selected.ids.length}
          onPress={() => editNights(selectedRows[0]!.night_editor!.to + '/dates', selected)} /> : null}
        {selectedGap && labels.change_minimum_nights ? <Button label={labels.change_minimum_nights} ink={colors}
          onPress={() => editNights(selectedRows[0]!.night_editor!.to + '/minimum', { ids: selected.ids, start: selectedGap.from, end: addLocalDays(selectedGap.to, -1) })} /> : null}
        <View style={styles.selectionAuxiliary}>
          <Button label={labels.cancel} ink={colors} commit onPress={() => { selectionAnchor.current = undefined; select(null) }} />
          {addStay && selected.ids.length === 1 && <View style={wide ? undefined : styles.selectionAction}>
            <Button label={labels.add_stay} ink={colors} disabled={Boolean(selected.ranges && selected.ranges.length > 1)} onPress={() => {
              void open(addStay, { product_id: selected.ids[0]!, check_in_date: selected.start, check_out_date: addLocalDays(selected.end, 1) })
            }} />
          </View>}
        </View>
        <Button label={labels.edit_selection} ink={colors} primary commit disabled={selectedRows.length !== selected.ids.length}
          onPress={() => editNights(selectedRows[0]!.night_editor!.to, selected)} />
      </View>
    </View>}
  </View>
})

const styles = StyleSheet.create({
  past: { opacity: 0.45 },
  screen: { flex: 1, minHeight: 0, minWidth: 0 },
  pulled: { position: 'absolute', left: 0, right: 0, paddingVertical: 16 },
  collapsedCalendar: { height: 0, overflow: 'hidden' },
  selectionFooter: { paddingHorizontal: 16, paddingVertical: 8, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  selectionActions: { gap: 8 },
  wideSelectionActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center' },
  selectionAuxiliary: { flexDirection: 'row', gap: 8 },
  selectionAction: { flex: 1, minWidth: 0 },
  header: allHomesVisual.header,
  headerLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  period: allHomesVisual.period,
  headerActions: allHomesVisual.headerActions,
  dateControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  compactDates: allHomesVisual.compactDates,
  control: allHomesVisual.control,
  iconControl: { paddingHorizontal: 0 },
  controlLabel: allHomesVisual.controlLabel,
  monthButton: allHomesVisual.monthButton,
  month: allHomesVisual.month,
  search: { width: '100%', maxWidth: 320 },
  dateHeader: { borderBottomWidth: StyleSheet.hairlineWidth },
  dateColumns: { alignItems: 'stretch' },
  day: allHomesVisual.day,
  weekday: allHomesVisual.weekday,
  dayNumber: allHomesVisual.dayNumber,
  channelMark: allHomesVisual.channelMark,
  pickerBackdrop: {
    flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16,
  },
  picker: { width: '100%', maxWidth: 360, maxHeight: '90%', borderRadius: 20, overflow: 'hidden' },
  pickerContent: { padding: 12, gap: 8 },
  pickerHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 8 },
  pickerMonths: { flexDirection: 'row', flexWrap: 'wrap' },
  pickerMonth: { width: '33.333%', padding: 2 },
  cells: { position: 'absolute', top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center' },
  pinned: { position: 'absolute', zIndex: 1, top: 0, bottom: 0, left: 0 },
  home: allHomesVisual.home,
  compactHome: allHomesVisual.compactHome,
  compactCover: allHomesVisual.compactCover,
  cover: allHomesVisual.cover,
  coverInitial: allHomesVisual.coverInitial,
  coverImage: { width: '100%', height: '100%' },
  homeText: { flex: 1, minWidth: 0 },
  homeName: allHomesVisual.homeName,
  homeMinimum: allHomesVisual.homeMinimum,
  night: { justifyContent: 'center', alignItems: 'stretch', borderLeftWidth: StyleSheet.hairlineWidth },
  nightValue: allHomesVisual.nightValue,
  nightAmount: allHomesVisual.nightAmount,
  struckPrice: { textDecorationLine: 'line-through' },
  nightMinimum: allHomesVisual.nightMinimum,
  overlay: { position: 'absolute', top: 64, left: 0, right: 0, alignItems: 'center' },
  notice: { alignItems: 'center', justifyContent: 'center', padding: 8 },
})
