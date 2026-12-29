import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { alpha, useMessage, useInkScheme } from '../catalog/ink'
import { CatalogReadPlaceholder } from '../catalog/CatalogReadPlaceholder'
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, View, useColorScheme, useWindowDimensions } from 'react-native'
import { Text } from '../Typography'
import type { DashboardHost, DashboardProps } from '../host'
import { DateTimeField, dateTimeValid } from '../DateTimeField'
import { ReadFailure } from '../ReadFailure'
import { Backdrop } from '../Backdrop'
import { pullControl } from '../pull'
import { dialogSurface, Modal } from '../Dialog'
import { IconButton, OutlineButton, SelectField } from '../FormControls'
import { ChevronRight, Menu } from '../Glyphs'
import { Chip, ChipRow } from '../Chips'
import { DocumentSheet } from '../DocumentSheet'
import { Picture } from '../Picture'
import { EmptyPanel } from '../catalog/Chrome'
import { Avatar, Clamped } from '../catalog/Rows'
import { useImage } from '../catalog/link'
import { dashboardPresentation } from '../../../../shared/dashboard-presentation'
import { insightsOverviewSchema, insightsPageSchema, type InsightsIndex, type InsightsOverview, type InsightsPage } from '../../../../shared/insights-contract'
import { INSIGHTS_LISTING_FILTERS, INSIGHTS_QUERY_KEYS, insightsPage, supportsInsightsListingFilters } from '../../../../shared/insights-pages'
import { inkOf } from '../ink'
import Svg, { Circle, Line, Polyline } from 'react-native-svg'

type Props = { host: DashboardHost; documentPath: string; colorScheme?: 'light' | 'dark'; route?: string; initialDocument?: unknown; unreadable?: DashboardProps['unreadable'] }
type Reading = { overview: InsightsOverview } | { page: InsightsPage }
const RANGES = [7, 30, 365] as const
/** Reviews on a page before Show all: two rows of two, or four on a phone. */
const REVIEWS_SHOWN = 4
const strongText = { fontWeight: '600' } as const

/** Performance: the overview of every Insights page and each metric page, read from the server's one contract. */
export function InsightsScreen({ host, documentPath, colorScheme, route, initialDocument, unreadable }: Props) {
  const say = useMessage(undefined, host)
  const system = useColorScheme()
  const mode = (colorScheme ?? system) === 'dark' ? 'dark' : 'light'
  const url = useMemo(() => new URL(documentPath, host.apiBaseUrl), [documentPath, host.apiBaseUrl])
  const overview = url.pathname === '/api/dashboard/insights/overview'
  const slug = url.searchParams.get('org')
  // The page's first paint drew the document at its own path; it is read again only when the path, the range or a refresh changes it.
  const [reading, setReading] = useState<{ path: string; value: Reading } | undefined>(() => initialDocument === undefined ? undefined
    : { path: url.pathname + url.search, value: overview ? { overview: insightsOverviewSchema.parse(initialDocument) } : { page: insightsPageSchema.parse(initialDocument) } })
  const drawn = useRef(reading?.path)
  drawn.current = reading?.path
  const [failure, setFailure] = useState<{ path: string; message: string }>()
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(count => count + 1), [])
  const [pulled, setPulled] = useState(false)
  const path = url.pathname + url.search
  useEffect(() => host.subscribeRefresh(retry), [host, retry])
  const served = useRef(initialDocument === undefined ? undefined : url.pathname + url.search)
  useEffect(() => {
    if (served.current === path && attempt === 0) return
    served.current = undefined
    const controller = new AbortController()
    host.request(path, 'GET', undefined, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return
        setPulled(false)
        setReading({ path, value: overview ? { overview: insightsOverviewSchema.parse(value) } : { page: insightsPageSchema.parse(value) } })
        setFailure(undefined)
      })
      .catch(cause => {
        if (controller.signal.aborted) return
        setPulled(false)
        setFailure({ path, message: say(cause, 'document') })
      })
    return () => controller.abort()
  }, [host, path, overview, attempt, say])
  const colors = inkOf(dashboardPresentation, mode)
  const rendered = useRef(false)
  const shown = reading?.path === path ? reading.value : undefined
  // A Marketing page is drawn from its stored connection; its provider's numbers are one request after that, failing on the cards with the reason.
  const values = shown && 'page' in shown ? shown.page.values : null
  const [numbers, setNumbers] = useState<{ path: string; page?: InsightsPage; failure?: string }>()
  const [numbersAttempt, setNumbersAttempt] = useState(0)
  useEffect(() => {
    if (!values) return
    const controller = new AbortController()
    setNumbers({ path: values })
    host.request(values, 'GET', undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setNumbers({ path: values, page: insightsPageSchema.parse(value) }) })
      .catch(cause => { if (!controller.signal.aborted) setNumbers({ path: values, failure: say(cause, 'read') }) })
    return () => controller.abort()
  }, [host, values, numbersAttempt, say])
  const read = values && numbers?.path === values ? numbers : values ? { path: values } : undefined
  const error = failure?.path === path ? failure.message : undefined
  useEffect(() => {
    if ((!shown && !error) || rendered.current) return
    rendered.current = true
    host.rendered?.().catch(cause => setFailure({ path, message: say(cause) }))
  }, [host, path, shown, error, say])
  const base = `/dashboard/${encodeURIComponent(slug ?? '')}/insights`
  const open = (to: string, replace?: boolean) => host.openRoute({ to, presentation: 'page', replace })
  const days = Number(url.searchParams.get('days') ?? 7)
  const overviewDays = overview ? url.searchParams.get('days') : route ? new URL(route, url).searchParams.get('days') : null
  const overviewTo = overviewDays ? `${base}?${new URLSearchParams({ days: overviewDays })}` : base
  // Recent issues lists what the overview's document already holds, on its own screen that goes back to Performance.
  const issues = overview && Boolean(route) && new URL(route!, url).pathname === `${base}/recent-issues`
  const title = shown && ('overview' in shown ? issues ? shown.overview.labels.recent_issues : shown.overview.labels.performance : shown.page.title)
  const backTo = issues ? overviewTo : undefined
  useEffect(() => { if (title) host.titled?.({ title, ...(backTo ? { back_to: backTo } : {}) }) }, [host, title, backTo])
  const pageLink = (id: string, metric?: string) => {
    const query = new URLSearchParams()
    const range = shown && 'overview' in shown ? shown.overview.range : undefined
    for (const name of ['start_date', 'end_date'] as const) {
      const value = range?.[name] ?? url.searchParams.get(name)
      if (value) query.set(name, value)
    }
    const compare = url.searchParams.get('compare')
    if (compare) query.set('compare', compare)
    if (url.pathname.startsWith('/api/dashboard/insights/quality/') && id.startsWith('quality/')) {
      for (const name of ['kind', 'location_id']) {
        const value = url.searchParams.get(name)
        if (value) query.set(name, value)
      }
    }
    const destination = insightsPage(id)
    if (destination && supportsInsightsListingFilters(destination)) {
      for (const name of INSIGHTS_LISTING_FILTERS) {
        const value = url.searchParams.get(name)
        if (value) query.set(name, value)
      }
    }
    if (overviewDays) query.set('days', overviewDays)
    if (metric) query.set('metric', metric)
    return `${base}/${id}${query.size ? `?${query}` : ''}`
  }
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const query = useMemo(() => route ? new URL(route, url).searchParams : new URLSearchParams(), [route, url])
  const focused = query.get('review')
  const focusedRow = useRef<React.ComponentRef<typeof View>>(null)
  const viewportHeight = useRef(0)
  const contentHeight = useRef(0)
  // Keep the offset fixed for this review so layout changes and refreshes leave manual scrolling alone.
  const [reveal, setReveal] = useState<{ path: string; review: string; offset: { x: number; y: number } }>()
  if (reveal && (reveal.path !== path || reveal.review !== focused)) setReveal(undefined)
  const revealFocusedReview = () => {
    const target = focusedRow.current
    const content = scroller.current?.getInnerViewRef()
    if (reveal || !focused || !target || !content || !viewportHeight.current || !contentHeight.current) return
    target.measureLayout(content, (_left, y, _width, height) => {
      if (target !== focusedRow.current || height <= 0 || y + height > contentHeight.current) return
      const offset = { x: 0, y: Math.max(0, y - Math.max(0, viewportHeight.current - height) / 2) }
      setReveal(previous => previous?.path === path && previous.review === focused ? previous : { path, review: focused, offset })
    })
  }
  useLayoutEffect(() => {
    if (Platform.OS !== 'android' && reveal) scroller.current?.scrollTo({ ...reveal.offset, animated: false })
  }, [reveal])
  if (!slug) throw new Error('Insights needs the organization in its document path')
  if (error && !shown) return <CatalogReadPlaceholder unread={error} unreadable={unreadable} retry={retry} scheme={mode} origin={host.apiBaseUrl} />
  // Android can run a scroll command ahead of Fabric's content layout. Commit the offset as a scroll-view prop once both layouts are known.
  return <ScrollView ref={scroller} contentOffset={Platform.OS === 'android' ? reveal?.offset : undefined}
    onLayout={({ nativeEvent: { layout } }) => { viewportHeight.current = layout.height; revealFocusedReview() }}
    onContentSizeChange={(_width, height) => { contentHeight.current = height; revealFocusedReview() }}
    refreshControl={pullControl(pulled, () => { setPulled(true); retry(); setNumbersAttempt(count => count + 1) }, colors.secondary)} style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={[styles.content, overview && { maxWidth: 896, paddingTop: 24 }]}>
    {error ? <ReadFailure color={colors.text} message={error} retry={retry} /> : null}
    {!shown ? error ? null : <ActivityIndicator /> : 'overview'
      in shown ? issues ? <RecentIssues data={shown.overview} open={open} pageLink={pageLink} colors={colors} /> : <Overview data={shown.overview} days={days}
        setDays={next => { if (next !== days) void host.openRoute({ to: next === 7 ? base : `${base}?days=${next}`, presentation: 'page', replace: true }) }}
        open={open} pageLink={pageLink} colors={colors} issuesTo={`${base}/recent-issues${overviewDays ? `?${new URLSearchParams({ days: overviewDays })}` : ''}`} />
        : <PageView key={path} data={read?.page ?? shown.page} numbers={read && !read.page ? { loading: read.failure === undefined, failure: read.failure, retry: () => setNumbersAttempt(count => count + 1) } : undefined}
          url={url} base={base} query={query} open={open} pageLink={pageLink} colors={colors} back={() => host.dismiss(overviewTo)}
          focused={focused} focusedRow={focusedRow} onFocusedLayout={revealFocusedReview} />}
  </ScrollView>
}

type Colors = (typeof dashboardPresentation)['light']
type Navigation = { open(to: string, replace?: boolean): Promise<void>; pageLink(id: string, metric?: string): string }

/** A page in the list of pages; the open one is filled. */
function PageLink({ label, onPress, colors, selected, testID }: { label: string; onPress(): void; colors: Colors; selected?: boolean; testID?: string }) {
  return <Pressable accessibilityRole="link" accessibilityState={{ selected }} testID={testID} onPress={onPress} style={[styles.link, selected && { backgroundColor: colors.text }]}>
    <Text style={{ color: selected ? colors.background : colors.text, ...selected && strongText }}>{label}</Text>
  </Pressable>
}

function PageList({ index, current, colors, ...navigation }: { index: InsightsIndex; current?: string; colors: Colors } & Navigation) {
  return <View accessibilityRole="list" testID="insights-pages">
    {index.sections.map(section => <View key={section.id} style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.text }]}>{section.title}</Text>
      {[...section.pages, ...(section.category_pages ?? [])].map(page => <PageLink key={page.id} colors={colors} label={page.title} selected={current === page.id}
        testID={`insights-page-${page.id.replace('/', '-')}`} onPress={() => void navigation.open(navigation.pageLink(page.id))} />)}
    </View>)}
  </View>
}

function CategoryAverages({ categories, colors, open, pageLink }: { categories: InsightsPage['category_averages']; colors: Colors } & Navigation) {
  if (!categories?.length) return null
  return <View testID="insights-category-averages">
    {categories.map(category => <Pressable key={category.page} accessibilityRole="link"
      onPress={() => void open(pageLink(category.page))}
      style={[styles.review, { borderColor: colors.border, flexDirection: 'row', justifyContent: 'space-between' }]}>
      <Text style={{ color: colors.text }}>{category.label}</Text>
      <Text style={{ color: colors.text, ...strongText }}>{category.display}</Text>
    </Pressable>)}
  </View>
}

/** Vue's Performance: opportunities to act on first, then the range, its headline numbers and one card per section. The pane's header carries the title. */
function Overview({ data, days, setDays, open, pageLink, colors, issuesTo }: { data: InsightsOverview; issuesTo: string; days: number; setDays(days: (typeof RANGES)[number]): void; colors: Colors } & Navigation) {
  const ink = inkOf(data.presentation, useInkScheme())
  const look = data.presentation
  // Three headline numbers share a phone's width, so they step down to the section size there and stay on one line.
  const { width } = useWindowDimensions()
  const narrow = width < 480
  const wide = width >= 1024
  const titles = { opportunities: data.labels.opportunities, pages: data.labels.all_insights }
  const [dialog, setDialog] = useState<keyof typeof titles>()
  // The sheet keeps the last one it drew through its closing animation, so it never empties as it slides away, also when a row inside it navigates.
  const [drawn, setDrawn] = useState(dialog)
  if (dialog && dialog !== drawn) setDrawn(dialog)
  const closeDialog = () => setDialog(undefined)
  const follow = (to: string) => { closeDialog(); return open(to) }
  const label = (range: number) => range === 7 ? data.labels.last_7_days : range === 30 ? data.labels.last_30_days : data.labels.last_365_days
  const card = [styles.card, { backgroundColor: ink.card, borderColor: ink.card_border, borderWidth: look.card_border_width },
    Platform.OS === 'web' ? { boxShadow: `0 ${look.shadow_offset_y}px ${look.shadow_radius}px ${alpha(colors.shadow, look.shadow_opacity)}` }
      : { shadowColor: colors.shadow, shadowOpacity: look.shadow_opacity, shadowRadius: look.shadow_radius / 2, shadowOffset: { width: 0, height: look.shadow_offset_y } }]
  const underline = (text: string, onPress: () => void, expanded?: boolean) => <Pressable accessibilityRole="button" aria-expanded={expanded} onPress={onPress}>
    <Text style={{ color: ink.text, fontSize: 14, ...strongText, textDecorationLine: 'underline' }}>{text}</Text>
  </Pressable>
  const opportunity = (item: InsightsOverview['opportunities'][number], wide?: boolean) => <Pressable key={item.id} accessibilityRole="link" onPress={() => void follow(item.path)}
    style={[card, wide ? null : { width: Math.min(316, width - 60) }]}>
    <Text style={{ color: ink.text, ...strongText, fontSize: 16 }}>{item.title}</Text>
    <Text style={{ color: ink.secondary, fontSize: 14 }}>{item.detail}</Text>
    {item.progress ? <View style={{ marginTop: 'auto', gap: 6, paddingTop: 12 }}>
      <View accessibilityRole="progressbar" accessibilityLabel={item.progress.label} accessibilityValue={{ min: 0, max: item.progress.total, now: item.progress.completed }}
        style={{ height: 5, backgroundColor: ink.border, borderRadius: 3 }}>
        <View style={{ height: 5, width: `${Math.round(item.progress.completed / item.progress.total * 100)}%`, backgroundColor: ink.accent, borderRadius: 3 }} />
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ color: ink.secondary, fontSize: 12 }}>{item.progress.label}</Text>
        <Text style={{ color: ink.secondary, fontSize: 12 }}>{item.progress.completed}/{item.progress.total}</Text>
      </View>
    </View> : null}
  </Pressable>
  const openMetric = (metric: InsightsOverview['summary'][number]) => void open(pageLink(metric.page, metric.key))
  const opportunities = data.opportunities.length ? <View style={{ gap: 16 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text accessibilityRole="header" style={[styles.sectionTitle, { color: ink.text }]}>{data.labels.opportunities}</Text>
        {underline(data.labels.show_all, () => setDialog('opportunities'), dialog === 'opportunities')}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -16, flexGrow: 0 }}
        contentContainerStyle={{ gap: 12, paddingHorizontal: 16, paddingVertical: 12 }}>{data.opportunities.map(item => opportunity(item))}</ScrollView>
    </View> : null
  return <View style={{ gap: 24 }}>
    {!wide ? opportunities : null}
    <View style={{ gap: 20 }}>
      <View accessibilityRole="tablist" aria-label={data.labels.performance_date_range} style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 24, maxWidth: '100%' }}>
        {RANGES.map(range => <Pressable key={range} accessibilityRole="tab" aria-selected={days === range} onPress={() => setDays(range)}
          style={{ paddingVertical: 12, borderBottomWidth: 2, borderColor: days === range ? ink.text : 'transparent' }}>
          <Text style={{ color: days === range ? ink.text : ink.secondary, fontSize: 13, ...strongText }}>{label(range)}</Text>
        </Pressable>)}
      </View>
      <MetricRows key={`${width}:${data.range.label}`} metrics={data.summary} across={wide ? data.summary.length : data.summary.length === 4 ? 2 : 3} size={narrow ? 18 : 24} gap={16} colors={ink} open={openMetric} />
    </View>
    <View style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'stretch' : undefined, gap: 16 }}>
      {data.sections.map(section => <View key={section.id} style={[card, wide ? { flex: 1, minWidth: 0 } : undefined]}>
        <Text accessibilityRole="header" style={[styles.sectionTitle, { color: ink.text }]}>{section.title}</Text>
        {section.id === 'quality' ? <>
          <View style={[styles.part, { borderColor: ink.border }]}>
            <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 15, ...strongText }}>{data.labels.overview}</Text>
            <QualityLink section={section} colors={ink} open={openMetric} />
          </View>
          <View testID="insights-rating-counts" style={[styles.part, { borderColor: ink.border }]}>
            <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 15 }}>{data.labels.ratings}</Text>
            {section.rating_counts?.map((rating, index) => <View key={rating.label} style={[styles.count, { borderColor: ink.border, borderTopWidth: index ? 1 : 0 }]}>
              <Text style={{ color: ink.text, fontSize: 24, ...strongText }}>{rating.count}</Text>
              <View>
                <Text style={{ color: ink.secondary, fontSize: 12 }}>{rating.label}</Text>
                <Text aria-hidden style={{ color: ink.accent, fontSize: 12 }}>★★★★★</Text>
              </View>
            </View>)}
          </View>
          <View style={[styles.part, { borderColor: ink.border, alignItems: 'flex-start' }]}>
            <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 15 }}>{data.labels.recent_issues}</Text>
            <Pressable accessibilityRole="link" onPress={() => void open(issuesTo)}>
              <Text style={{ color: ink.text, fontSize: 14, ...strongText, textDecorationLine: 'underline' }}>{data.labels.view_recent_issues}</Text>
            </Pressable>
          </View>
        </> : <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ flex: 1, minWidth: 0, gap: 16 }}>
            <MetricRows key={`${width}:${data.range.label}`} metrics={section.metrics} across={2} size={18} gap={12} colors={ink} open={openMetric} />
          </View>
          <Pressable accessibilityRole="link" accessibilityLabel={section.title} hitSlop={12} onPress={() => openMetric(section.metrics[0]!)}>
            <ChevronRight size={18} color={ink.secondary} />
          </Pressable>
        </View>}
      </View>)}
    </View>
    {wide ? opportunities : null}
    <View style={{ alignItems: 'flex-start', gap: 16 }}>
      {underline(data.labels.all_insights, () => setDialog('pages'), dialog === 'pages')}
    </View>
    {/* Show all and All insights open in the shared sheet: its title, its Close, and what it lists. */}
    <DocumentSheet visible={Boolean(dialog)} sheet={drawn ? { id: `insights-${drawn}`, accessibility_label: titles[drawn], close_label: data.close_label, compact_below: 768, max_width: 480, corner_radius: 20 } : undefined}
      ink={ink} busy={false} dismiss={closeDialog}>
      {() => drawn ? <View style={{ width: '100%', paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24, gap: 12 }}>
        {drawn === 'opportunities' ? data.opportunities.map(item => opportunity(item, true))
          : <PageList index={data.index} colors={ink} open={follow} pageLink={pageLink} />}
      </View> : null}
    </DocumentSheet>
  </View>
}

/** The period's reviews below five stars, each opening the review it names: what was reviewed, its photo, who wrote it and what they said. */
function RecentIssues({ data, open, pageLink, colors }: { data: InsightsOverview; colors: Colors } & Navigation) {
  if (!data.recent_issues.length) return <EmptyPanel title={data.labels.no_recent_issues_in_this_period} illustration="/images/empty-states/reviews.webp" ink={colors} />
  return <View testID="insights-recent-issues">
    <Text style={{ color: colors.secondary, fontSize: 13 }}>{data.range.label}</Text>
    {data.recent_issues.map(issue => <Pressable key={issue.id} accessibilityRole="link" onPress={() => {
      const to = pageLink(issue.page)
      void open(`${to}${to.includes('?') ? '&' : '?'}review=${encodeURIComponent(issue.id)}`)
    }} style={[styles.review, { borderColor: colors.border, flexDirection: 'row', gap: 16, paddingVertical: 16 }]}>
      <View style={{ width: 56, height: 56, borderRadius: 8, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.muted }}>
        {issue.image ? <Image accessibilityIgnoresInvertColors source={{ uri: issue.image }} style={{ width: 56, height: 56 }} />
          : <Picture name="i-lucide-star" size={20} color={colors.secondary} />}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text style={{ color: colors.text, ...strongText }}>{issue.line}</Text>
        <Text style={{ color: colors.secondary }}>{issue.author ? `${issue.author} · ` : ''}<Stars rating={issue.rating} label={issue.rating_label} color={colors.accent} /></Text>
        {issue.content ? <Text style={{ color: colors.secondary }}>{issue.content}</Text> : null}
      </View>
    </Pressable>)}
  </View>
}

/** A share of 100 as a ring around what it holds. */
function Ring({ share, size, stroke, colors, children }: { share: number; size: number; stroke: number; colors: Colors; children: React.ReactNode }) {
  const center = size / 2, radius = center - stroke / 2 - 0.5, around = 2 * Math.PI * radius
  return <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
    <Svg width={size} height={size} style={[StyleSheet.absoluteFill, { transform: [{ rotate: '-90deg' }] }]}>
      <Circle cx={center} cy={center} r={radius} fill="none" stroke={colors.border} strokeWidth={stroke} />
      {share ? <Circle cx={center} cy={center} r={radius} fill="none" stroke={colors.accent} strokeWidth={stroke} strokeDasharray={[around * share / 100, around]} /> : null}
    </Svg>
    {children}
  </View>
}

/** The share of ratings that are five stars, as a ring and a number over the overall rating; it opens the Overall rating page. */
function QualityLink({ section, colors, open }: { section: InsightsOverview['sections'][number]; colors: Colors; open(metric: InsightsOverview['summary'][number]): void }) {
  const [fiveStar, overall] = section.metrics
  const [five, below] = section.rating_counts ?? []
  const total = (five?.count ?? 0) + (below?.count ?? 0)
  return <Pressable accessibilityRole="link" onPress={() => open(fiveStar!)} style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
    <View aria-hidden><Ring share={total ? five!.count / total * 100 : 0} size={72} stroke={5} colors={colors}>
      <Text style={{ color: colors.accent, fontSize: 9 }}>★★★★★</Text>
    </Ring></View>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text style={{ color: colors.text, fontSize: 24, ...strongText }}>{fiveStar!.display}</Text>
      <Text style={{ color: colors.secondary, fontSize: 12 }}>{fiveStar!.label}</Text>
      <Text style={{ color: colors.text, fontSize: 12, ...strongText }}>{overall!.display} {overall!.label}</Text>
    </View>
    <ChevronRight size={18} color={colors.secondary} />
  </Pressable>
}

/** Numbers in even columns, all one size: when one is wider than its column, the rows take fewer. */
function MetricRows({ metrics, across, size, gap, colors, open }: { metrics: InsightsOverview['summary']; across: number; size: number; gap: number; colors: Colors; open(metric: InsightsOverview['summary'][number]): void }) {
  const [columns, setColumns] = useState(across)
  const line = Math.ceil(size * 1.4)
  const { fontScale } = useWindowDimensions()
  return Array.from({ length: Math.ceil(metrics.length / columns) }, (_, row) => <View key={row} style={{ flexDirection: 'row', gap }}>
    {Array.from({ length: columns }, (_, column) => {
      const metric = metrics[row * columns + column]
      return metric ? <Pressable key={`${metric.page}:${metric.key}`} accessibilityRole="link" onPress={() => open(metric)} style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text onLayout={event => { if (columns > 1 && event.nativeEvent.layout.height > line * fontScale * 1.5) setColumns(columns - 1) }}
          style={{ color: colors.text, fontSize: size, lineHeight: line, ...strongText }}>{metric.display}</Text>
        <Text style={{ color: colors.secondary, fontSize: 12 }}>{metric.label}</Text>
      </Pressable> : <View key={column} style={{ flex: 1 }} />
    })}
  </View>)
}

const Stars = ({ rating, label, color }: { rating: number; label: string; color: string }) =>
  <Text accessibilityRole="image" accessibilityLabel={label} style={{ color }}>{'★'.repeat(rating)}</Text>

/** `numbers` is a Marketing page's provider read while it is outstanding, or why it failed. */
function PageView({ data, numbers, url, base, query, open, pageLink, colors, back, focused, focusedRow, onFocusedLayout }: { data: InsightsPage; numbers?: { loading: boolean; failure?: string; retry(): void }; url: URL; base: string; query: URLSearchParams; colors: Colors; back(): Promise<void>; focused: string | null; focusedRow: React.Ref<React.ComponentRef<typeof View>>; onFocusedLayout(): void } & Navigation) {
  const wide = useWindowDimensions().width >= 768
  const [listOpen, setListOpen] = useState(false)
  const [rangeOpen, setRangeOpen] = useState(false)
  const [offeringOpen, setOfferingOpen] = useState(false)
  const [listingPicker, setListingPicker] = useState<{ choice: NonNullable<InsightsPage['filters']['listings']>[number]; selected: string[] }>()
  const chartable = data.metrics.filter(metric => metric.chartable)
  const metric = query.get('metric')
  const selected = chartable.find(candidate => candidate.key === metric) ?? chartable[0]
  const [allReviews, setAllReviews] = useState(false)
  // The review the address names is among those shown, however far down the list it is.
  const { reviews, read_more: readMore } = data.list?.kind === 'reviews' ? data.list : { reviews: [], read_more: '' }
  const shown = allReviews || reviews.findIndex(review => review.id === focused) >= REVIEWS_SHOWN ? reviews : reviews.slice(0, REVIEWS_SHOWN)
  const current = url.pathname.split('/').slice(-2).join('/')
  const pagePath = url.pathname.replace('/api/dashboard/insights', base)
  /** The chosen number is in the address, in place of the one shown before: Back leaves the page. */
  const metricLink = (key: string) => {
    const next = new URLSearchParams(query)
    next.set('metric', key)
    return `${pagePath}?${next}`
  }
  const filterLink = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams()
    for (const name of INSIGHTS_QUERY_KEYS) { const value = url.searchParams.get(name); if (value) next.set(name, value) }
    const days = query.get('days')
    if (days) next.set('days', days)
    // Another kind reads its own numbers, so the chosen one is dropped.
    if (metric && !('kind' in changes)) next.set('metric', metric)
    for (const [name, value] of Object.entries(changes)) { if (value === undefined || value === 'all') next.delete(name); else next.set(name, value) }
    return `${pagePath}${next.size ? `?${next}` : ''}`
  }
  const range = data.filters.range
  const [start, setStart] = useState(range.start_date)
  const [end, setEnd] = useState(range.end_date)
  const customRange = url.searchParams.has('start_date') || url.searchParams.has('end_date')
  const valid = dateTimeValid('date', start) && dateTimeValid('date', end) && start <= end
  function toggleRange() {
    if (!rangeOpen) {
      setStart(range.start_date)
      setEnd(range.end_date)
    }
    setRangeOpen(!rangeOpen)
  }
  function applyRange(changes: { start_date?: string; end_date?: string }) {
    setRangeOpen(false)
    void open(filterLink({ start_date: changes.start_date, end_date: changes.end_date }))
  }
  const comparison = data.filters.compare ? <View style={{ alignSelf: 'flex-start', minWidth: 220, gap: 6 }}>
    <Text style={{ color: colors.text }}>{data.filters.compare.label}</Text>
    <SelectField label={data.filters.compare.label} value={data.filters.compare.selected} choices={data.filters.compare.options}
      setValue={compare => void open(filterLink({ compare }))} ink={colors} />
  </View> : null
  return <View style={[styles.row, { alignItems: 'flex-start' }]} testID={`insights-${url.pathname.split('/').slice(-2).join('-')}`}>
    {wide && data.index ? <View style={styles.aside}>
      <Pressable accessibilityRole="link" onPress={() => void back()}><Text style={[styles.sectionTitle, { color: colors.text, fontSize: 20 }]}>{data.labels.performance}</Text></Pressable>
      <PageList index={data.index} current={current} colors={colors} open={open} pageLink={pageLink} /></View> : null}
    <View style={[styles.column, { flex: 1, minWidth: 0 }]}>
      {/* The page's title is in the header beside Back. On a phone the glyph opens the page list; wider, the list is beside the page. */}
      {!wide && data.index ? <IconButton icon={Menu} label={data.labels.pages} expanded={listOpen} onPress={() => setListOpen(!listOpen)} ink={colors} /> : null}
      {listOpen && !wide && data.index ? <PageList index={data.index} current={current} colors={colors} open={open} pageLink={pageLink} /> : null}
      {data.subtitle ? <Text style={{ color: colors.secondary }}>{data.subtitle}</Text> : null}
      <ChipRow>
        {data.filters.offering ? <Chip accessibilityRole="link" ink={colors} label={data.filters.offering.label} testID="insights-offering-pill" selected={false} onPress={() => setOfferingOpen(!offeringOpen)} /> : null}
        <Chip accessibilityRole="link" ink={colors} label={`${data.filters.range.start_label} → ${data.filters.range.end_label}`} testID="insights-date-range-pill" selected={customRange} onPress={toggleRange} />
        {data.filters.listings?.map(choice => <Chip accessibilityRole="link" key={choice.param} ink={colors}
          label={choice.selected.length ? `${choice.label} (${choice.selected.length})` : choice.label}
          selected={choice.selected.length > 0} onPress={() => setListingPicker({ choice, selected: choice.selected })} />)}
      </ChipRow>
      <Modal visible={Boolean(listingPicker)} transparent animationType="fade" presentationStyle="overFullScreen" onRequestClose={() => setListingPicker(undefined)}>{listingPicker ? <>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Backdrop onPress={() => setListingPicker(undefined)} color={colors.scrim} />
          <View role="dialog" accessibilityViewIsModal accessibilityLabel={listingPicker.choice.label}
            style={{ ...dialogSurface(colors), width: 480, maxWidth: '96%', maxHeight: '88%', padding: 0, gap: 0, overflow: 'hidden' }}>
            <ScrollView contentContainerStyle={{ padding: 20, gap: 12 }}>
              <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.text }]}>{listingPicker.choice.label}</Text>
              <View style={styles.row}>
                {listingPicker.choice.options.map(option => <Chip accessibilityRole="link" key={option.value} ink={colors} label={option.label}
                  selected={listingPicker.selected.includes(option.value)} onPress={() => setListingPicker({
                    ...listingPicker, selected: listingPicker.selected.includes(option.value)
                      ? listingPicker.selected.filter(value => value !== option.value) : [...listingPicker.selected, option.value],
                  })} />)}
              </View>
              <View style={styles.row}>
                <OutlineButton label={data.labels.reset} ink={colors} onPress={() => setListingPicker({ ...listingPicker, selected: [] })} />
                <OutlineButton label={data.labels.apply} ink={colors} onPress={() => {
                  setListingPicker(undefined)
                  const { choice, selected } = listingPicker
                  void open(filterLink({ [choice.param]: selected.length ? JSON.stringify(selected) : undefined }))
                }} />
              </View>
            </ScrollView>
          </View>
        </View>
      </> : null}</Modal>
      {offeringOpen && data.filters.offering ? data.filters.offering.choices.map(choice => <View key={choice.param} style={styles.column}>
        <Text style={{ color: colors.secondary }}>{choice.legend}</Text>
        <View style={styles.row}>{choice.options.map(option => <Chip accessibilityRole="link" key={option.value} ink={colors} label={option.label} selected={choice.selected === option.value}
          onPress={() => { if (option.value !== choice.selected) void open(filterLink({ [choice.param]: option.value })) }} />)}</View>
      </View>) : null}
      {rangeOpen ? <View role="group" accessibilityLabel={data.labels.performance_date_range} style={styles.column}>
        <View style={styles.row}>
          <View style={styles.dateField}>
            <Text style={{ color: colors.secondary }}>{data.labels.start_date}</Text>
            <DateTimeField kind="date" today={range.today} max={end} label={data.labels.start_date} value={start} setValue={setStart} ink={colors} />
          </View>
          <View style={styles.dateField}>
            <Text style={{ color: colors.secondary }}>{data.labels.end_date}</Text>
            <DateTimeField kind="date" today={range.today} min={start} label={data.labels.end_date} value={end} setValue={setEnd} ink={colors} />
          </View>
        </View>
        <View style={styles.row}>
          {customRange ? <OutlineButton ink={colors} label={data.labels.reset} onPress={() => applyRange({})} /> : null}
          <OutlineButton ink={colors} label={data.labels.cancel} onPress={() => setRangeOpen(false)} />
          <OutlineButton ink={colors} label={data.labels.apply} disabled={!valid} onPress={() => applyRange({ start_date: start, end_date: end })} />
        </View>
      </View> : null}
      {data.note && !data.action ? <Text style={{ color: colors.secondary }}>{data.note}</Text> : null}
      {data.action ? <View style={[styles.box, { backgroundColor: colors.muted, alignItems: 'flex-start' }]}>
        {data.note ? <Text style={{ color: colors.text }}>{data.note}</Text> : null}
        <OutlineButton ink={colors} label={data.action.label} onPress={() => void open(data.action!.to)} />
      </View> : numbers?.failure ? <ReadFailure color={colors.text} message={numbers.failure} retry={numbers.retry} /> : <>
        <View style={[styles.row, { columnGap: 24, paddingVertical: 8 }]} testID="insights-metrics">
          {data.metrics.map(candidate => <Pressable key={candidate.key} accessibilityRole={candidate.chartable ? 'link' : 'text'} disabled={!candidate.chartable}
            accessibilityState={{ selected: candidate.key === selected?.key }} onPress={() => { if (candidate.key !== selected?.key) void open(metricLink(candidate.key), true) }} testID={`insights-metric-${candidate.key}`}>
            {numbers?.loading ? <ActivityIndicator style={styles.figure} /> : <Text style={[styles.figureValue, { color: colors.text }]}>{candidate.display}</Text>}
            <Text style={{ color: colors.text, textDecorationLine: candidate.chartable ? 'underline' : 'none' }}>{candidate.label}</Text>
          </Pressable>)}
        </View>
        {selected ? <Chart key={`${selected.key}:${range.start_date}:${range.end_date}`} page={data} metric={selected.key} label={selected.label} colors={colors}
          comparison={comparison} /> : comparison}
        <CategoryAverages categories={data.category_averages} colors={colors} open={open} pageLink={pageLink} />
        {data.list?.kind === 'reviews' ? <View testID="insights-reviews" style={styles.column}>
          <Text accessibilityRole="header" style={[styles.listTitle, { color: colors.text }]}>{data.list.heading}</Text>
          <View style={styles.reviews}>
            {shown.map(review => <ReviewCard key={review.id} review={review} title={data.title} readMore={readMore} privateFeedback={data.labels.private_feedback}
              marked={focused === review.id} target={focused === review.id ? focusedRow : undefined}
              onLayout={focused === review.id ? onFocusedLayout : undefined} colors={colors} />)}
          </View>
          {shown.length < data.list.reviews.length ? <Pressable accessibilityRole="button" onPress={() => setAllReviews(true)} style={[styles.showAll, { backgroundColor: colors.muted }]}>
            <Text style={{ color: colors.text, ...strongText }}>{data.list.show_all}</Text>
          </Pressable> : null}
          {data.list.reviews.length ? null : <Text style={{ color: colors.secondary }}>{data.list.empty}</Text>}
          {data.list.homes ? <Table table={data.list.homes} colors={colors} /> : null}
        </View> : data.list ? [data.list, ...data.list.also].map(table => <Table key={table.heading} table={table} colors={colors} />) : null}
      </>}
    </View>
  </View>
}

type PageReview = Extract<NonNullable<InsightsPage['list']>, { kind: 'reviews' }>['reviews'][number]
/** One guest's review: who, when and where, the page's score, and their words; the rest opens under Read more. */
function ReviewCard({ review, title, readMore, privateFeedback, marked, target, onLayout, colors }: { review: PageReview; title: string; readMore: string; privateFeedback: string; marked: boolean; target?: React.Ref<React.ComponentRef<typeof View>>; onLayout?: () => void; colors: Colors }) {
  const two = useWindowDimensions().width >= 1024
  const image = useImage()
  const [opened, setOpened] = useState(false)
  const [clipped, setClipped] = useState(false)
  const expanded = opened || marked
  const scored = review.category_rating !== undefined
  const more = clipped || Boolean(review.categories || review.private_feedback)
  const star = <Text style={{ color: colors.accent }}>★</Text>
  // The focused card gets a layout event even when expanding it leaves its size unchanged.
  return <View key={marked ? 'focused' : undefined} ref={target} onLayout={onLayout} testID={`insights-review-${review.id}`}
    style={[styles.reviewCard, { width: two ? '48.5%' : '100%', borderColor: colors.border }, marked && { backgroundColor: colors.muted }]}>
    <View style={styles.reviewer}>
      <Avatar image={review.image_url ? image(review.image_url).uri : null} label={review.author} size={44} ink={marked ? { ...colors, muted: colors.background } : colors} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: colors.text, ...strongText }}>{review.author}</Text>
        <Text style={{ color: colors.secondary }}>{review.line}</Text>
      </View>
    </View>
    <View style={styles.reviewer}>
      <Text style={{ color: colors.text, ...strongText }}>{title}</Text>
      {scored ? <Text style={{ color: colors.text }}>{star} {review.category_rating}</Text>
        : <Text accessibilityRole="image" accessibilityLabel={review.rating_label} style={{ color: colors.text }}>{star} {review.rating}</Text>}
    </View>
    {review.title ? <Text style={{ color: colors.text, ...strongText }}>{review.title}</Text> : null}
    {review.content ? <Clamped text={review.content} lines={3} open={expanded} measured={setClipped} style={{ color: colors.text }} /> : null}
    {expanded ? <>
      {scored ? <Text style={{ color: colors.secondary, fontSize: 12 }}>{review.rating_label}</Text> : null}
      {review.categories ? <Text style={{ color: colors.secondary, fontSize: 12 }}>{review.categories}</Text> : null}
      {review.private_feedback ? <View style={[styles.box, { backgroundColor: marked ? colors.background : colors.muted, gap: 4 }]}>
        <Text style={{ color: colors.text, fontSize: 12, ...strongText }}>{privateFeedback}</Text>
        <Text style={{ color: colors.secondary }}>{review.private_feedback}</Text>
      </View> : null}
    </> : more ? <Pressable accessibilityRole="button" onPress={() => setOpened(true)} style={{ alignSelf: 'flex-start' }}>
      <Text style={{ color: colors.text, textDecorationLine: 'underline', ...strongText }}>{readMore}</Text>
    </Pressable> : null}
  </View>
}

/** Homes and other offerings show their photo, their change and their number, a share in a ring; other tables show every column. */
function Table({ table, colors }: { table: Pick<Extract<NonNullable<InsightsPage['list']>, { kind: 'rows' }>, 'heading' | 'columns' | 'rows' | 'empty' | 'rate_label' | 'change_label'>; colors: Colors }) {
  const image = useImage()
  const phone = useWindowDimensions().width < 768
  if (table.rate_label) {
    const rate = { width: table.rows.length && table.rows.every(row => row.share !== undefined) ? phone ? 56 : 76 : 88 }
    const label = (words: string, column?: { width: number }) => <Text style={[styles.offeringCell, column, { color: colors.secondary, fontSize: 12, textTransform: 'uppercase' }]}>{words}</Text>
    // Every row's change is as wide as the widest one, which each cell holds unseen, so it keeps to one line and the column stays straight.
    const widest = table.rows.reduce((longest, row) => (row.change?.length ?? 0) > longest.length ? row.change! : longest, '').replace(/\d/g, '0').replace(/^-/, '+')
    const change = (content: React.ReactNode) => table.change_label ? <View style={phone ? { minWidth: 64, maxWidth: 104 } : { minWidth: 76 }}>
      <View aria-hidden style={{ height: 0, overflow: 'hidden' }}>{label(table.change_label)}<Text>{widest}</Text></View>
      {content}
    </View> : null
    return <View role="table" testID="insights-list">
      <View style={[styles.offeringRow, phone && { gap: 8 }, { borderColor: colors.border, alignItems: 'flex-end' }]}>
        <Text accessibilityRole="header" style={[styles.listTitle, { flex: 1, color: colors.text }]}>{table.heading}</Text>
        {table.change_label ? change(label(table.change_label)) : null}
        {label(table.rate_label, rate)}
      </View>
      {table.rows.map(row => {
        const details = table.columns.slice(1).map((column, index) => <Text key={column.label} style={{ color: colors.secondary, fontSize: 12 }}>{column.label} · {row.cells[index + 1]}</Text>)
        return <View key={row.key} testID={`insights-offering-${row.key}`} style={[styles.offeringRow, phone && { gap: 8 }, { borderColor: colors.border }]}>
          {row.image_url === undefined ? null : <View style={[styles.offeringPhoto, { backgroundColor: colors.muted }]}>
            {row.image_url ? <Image accessibilityIgnoresInvertColors source={image(row.image_url)} resizeMode="cover" style={styles.offeringPhoto} /> : null}
          </View>}
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: phone ? 8 : 12 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={2} style={{ color: colors.text, ...strongText }}>{row.label}</Text>
                {phone ? null : details}
              </View>
              {change(<Text style={[styles.offeringCell, { color: colors.text }]}>{row.change}</Text>)}
            </View>
            {phone ? details : null}
          </View>
          <View style={[rate, { alignItems: 'center' }]}>
            {row.share === undefined ? <Text style={{ color: colors.text, textAlign: 'center', ...strongText }}>{row.cells[0]}</Text>
              : <Ring share={row.share ?? 0} size={52} stroke={4} colors={colors}><Text style={{ color: colors.text, fontSize: 12, ...strongText }}>{row.cells[0]}</Text></Ring>}
          </View>
        </View>
      })}
      {table.rows.length ? null : <Text style={{ color: colors.secondary, paddingVertical: 12 }}>{table.empty}</Text>}
    </View>
  }
  return <View role="table" testID="insights-list" style={styles.column}>
    <View style={[styles.tableRow, { borderColor: colors.border }]}>
      <Text style={[styles.cell, { flex: 2, color: colors.secondary }]}>{table.heading}</Text>
      {table.columns.map(column => <Text key={column.label} style={[styles.cell, styles.numeric, { color: colors.secondary }]}>{column.label}</Text>)}
    </View>
    {table.rows.map(row => <View key={row.key} style={[styles.tableRow, { borderColor: colors.border }]}>
      <Text style={[styles.cell, { flex: 2, color: colors.text }]}>{row.label}</Text>
      {row.cells.map((cell, position) => <Text key={position} style={[styles.cell, styles.numeric, { color: colors.text }]}>{cell}</Text>)}
    </View>)}
    {table.rows.length ? null : <Text style={{ color: colors.secondary }}>{table.empty}</Text>}
  </View>
}

/** The two periods on one scale, each point over the one it follows: what changed beside the lines, or above them on a phone, as Airbnb lays it out. */
function Chart({ page, metric, label, colors, comparison }: { page: InsightsPage; metric: string; label: string; colors: Colors; comparison: React.ReactNode }) {
  const chart = page.series.charts[metric]!
  const { dates } = page.series
  const [selected, setSelected] = useState<number>()
  const [width, setWidth] = useState(0)
  const screen = useWindowDimensions().width
  const wide = screen >= 1024
  const height = screen >= 640 ? 288 : 224
  const bottom = chart.axis[0]!.value
  const top = chart.axis.at(-1)!.value
  const y = (value: number) => height - 4 - (value - bottom) / (top - bottom) * (height - 8)
  const x = (index: number) => (index + 0.5) / chart.points.length * width
  const periods = chart.previous_points && page.series.period_labels ? page.series.period_labels
    : page.series.current_period_label ? [page.series.current_period_label] : []
  const nothing = (points: typeof chart.points) => !points.some(point => point.value)
  // With nothing in the period the chart is its grid and the sentence, not a line along zero.
  const empty = nothing(chart.points) ? page.series.empty : undefined
  const sentence = empty ?? chart.change_sentence
  const draw = (points: typeof chart.points, dotted: boolean) => {
    if (empty && nothing(points)) return null
    const segments: Array<Array<{ x: number; y: number }>> = []
    points.forEach(({ value }, index) => {
      if (value === null) return
      if (index === 0 || points[index - 1]?.value === null) segments.push([])
      segments.at(-1)!.push({ x: x(index), y: y(value) })
    })
    const color = dotted ? colors.chart_comparison : colors.chart_line
    return segments.map(positions => positions.length === 1
      ? <Circle key={positions[0]!.x} cx={positions[0]!.x} cy={positions[0]!.y} r={3} fill={color} />
      : <Polyline key={positions[0]!.x} points={positions.map(point => `${point.x},${point.y}`).join(' ')} fill="none" stroke={color}
          strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dotted ? [1, 7] : undefined} />)
  }
  const every = Math.ceil(dates.length / 3)
  return <View testID="insights-chart" style={[styles.chartSection, { backgroundColor: colors.muted }, wide && { flexDirection: 'row', gap: 32, marginHorizontal: 0, paddingHorizontal: 24 }]}>
    <View style={[{ gap: 16 }, wide && { width: 240 }]}>
      <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 24, lineHeight: 32, ...strongText }}>{label}</Text>
      {comparison}
      {sentence ? <Text testID="insights-change" style={{ color: colors.text, fontSize: 16, lineHeight: 24 }}>{sentence}</Text> : null}
    </View>
    <View style={[{ gap: 16 }, wide && { flex: 1, minWidth: 0 }]}>
      {periods.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: 16, rowGap: 4 }} testID="insights-period-legend">
        {periods.map((period, index) => <View key={period} style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
          <Text style={{ color: colors.secondary, fontSize: 12 }}>{period}</Text>
          <Svg width={18} height={8} accessible={false}>
            <Line x1={2} y1={4} x2={16} y2={4} stroke={index ? colors.chart_comparison : colors.chart_line} strokeWidth={3}
              strokeLinecap="round" strokeDasharray={index ? [1, 6] : undefined} />
          </Svg>
        </View>)}
      </View> : null}
      <View style={styles.chart}>
        <View style={[styles.axis, { height }]}>{[...chart.axis].reverse().map(tick => <Text key={tick.value} style={{ color: colors.text, fontSize: 11 }}>{tick.label}</Text>)}</View>
        <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
          <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ height }}>
            <View testID="insights-chart-days" style={{ flex: 1, flexDirection: 'row' }}>
              {dates.map((date, index) => {
                const point = chart.points[index]!
                const prior = chart.previous_points?.[index]
                return point.value === null && prior?.value == null ? <View key={date.date} style={{ flex: 1 }} /> :
                  <Pressable key={date.date} accessibilityRole="button" onPress={() => setSelected(index)} onFocus={() => setSelected(index)}
                    onHoverIn={() => setSelected(index)} onHoverOut={() => setSelected(undefined)} style={{ flex: 1 }}
                    accessibilityLabel={[date.label, point.display, prior && page.series.previous_date_labels?.[index], prior?.display].filter(Boolean).join(' · ')} />
              })}
            </View>
            {width > 0 ? <Svg width={width} height={height} accessible={false} pointerEvents="none" style={StyleSheet.absoluteFill}>
              {chart.axis.flatMap((tick, index) => index ? [(tick.value + chart.axis[index - 1]!.value) / 2, tick.value] : [tick.value])
                .map(value => <Line key={value} x1={0} y1={y(value)} x2={width} y2={y(value)} stroke={colors.border} strokeWidth={1} />)}
              {selected !== undefined ? <Line x1={x(selected)} y1={4} x2={x(selected)} y2={height - 4} stroke={colors.chart_comparison} strokeWidth={1} /> : null}
              {draw(chart.points, false)}
              {chart.previous_points ? draw(chart.previous_points, true) : null}
            </Svg> : null}
            {/* What the chosen point reads, over the chart beside its guide, so nothing under it moves. */}
            <View accessibilityLiveRegion="polite" pointerEvents="none" style={{ position: 'absolute', top: 8, ...selected === undefined ? null : x(selected) < width / 2 ? { left: x(selected) + 8 } : { right: width - x(selected) + 8 } }}>
              {selected === undefined ? null : <View style={{ backgroundColor: colors.background, borderColor: colors.border, borderWidth: 1, borderRadius: 8, padding: 8, gap: 2 }}>
                <Text style={{ color: colors.text, fontSize: 12, ...strongText }}>{dates[selected]!.label}</Text>
                <Text style={{ color: colors.text, fontSize: 12 }}>{chart.points[selected]!.display}</Text>
                {chart.previous_points?.[selected] ? <Text style={{ color: colors.secondary, fontSize: 12 }}>
                  {[page.series.previous_date_labels?.[selected], chart.previous_points[selected].display].filter(Boolean).join(' · ')}</Text> : null}
              </View>}
            </View>
          </View>
          <View style={{ height: 16 }}>{width > 0 ? dates.map((date, index) => index % every ? null
            : <Text key={date.date} numberOfLines={1} style={{ position: 'absolute', left: x(index) - 50, width: 100, textAlign: 'center', color: colors.text, fontSize: 11 }}>{date.label}</Text>) : null}</View>
        </View>
      </View>
    </View>
  </View>
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48, maxWidth: 1100, width: '100%', alignSelf: 'center' },
  column: { gap: 16 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' },
  section: { marginBottom: 12 },
  sectionTitle: { fontSize: 17, ...strongText, paddingVertical: 8 },
  figure: { minWidth: 120, gap: 4 },
  figureValue: { fontSize: 28, ...strongText },
  link: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, minHeight: 36, justifyContent: 'center' },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 12 },
  aside: { width: 240, paddingEnd: 16 },
  dateField: { flexGrow: 1, minWidth: 146, gap: 4 },
  part: { borderTopWidth: 1, marginHorizontal: -16, paddingHorizontal: 16, paddingTop: 14, gap: 12 },
  count: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 8 },
  review: { borderBottomWidth: 1, paddingVertical: 12, gap: 4 },
  listTitle: { fontSize: 20, ...strongText },
  reviews: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 16 },
  reviewCard: { borderWidth: 1, borderRadius: 12, padding: 20, gap: 12 },
  reviewer: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  showAll: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', borderRadius: 8, paddingHorizontal: 20 },
  offeringRow: { flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: 1, paddingVertical: 12 },
  offeringPhoto: { width: 48, height: 48, borderRadius: 8, overflow: 'hidden' },
  offeringCell: { textAlign: 'center' },
  box: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, gap: 12 },
  tableRow: { flexDirection: 'row', borderBottomWidth: 1, paddingVertical: 8, gap: 8 },
  cell: { flex: 1 },
  numeric: { textAlign: 'right' },
  chartSection: { marginHorizontal: -16, paddingHorizontal: 16, paddingVertical: 24, gap: 24 },
  chart: { flexDirection: 'row', gap: 8 },
  axis: { justifyContent: 'space-between', alignItems: 'flex-end' },
})
