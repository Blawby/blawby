import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useColorScheme, useWindowDimensions } from 'react-native'
import type { DashboardHost } from '../host'
import { dashboardPresentation } from '../../../../shared/dashboard-presentation'
import { insightsOverviewSchema, insightsPageSchema, type InsightsIndex, type InsightsOverview, type InsightsPage } from '../../../../shared/insights-contract'

type Props = { host: DashboardHost; documentPath: string; colorScheme?: 'light' | 'dark'; route?: string; initialDocument?: unknown }
type Reading = { overview: InsightsOverview } | { page: InsightsPage }
const RANGES = [7, 30, 365] as const

/** Performance: the overview of every Insights page and each metric page, read from the server's one contract. */
export function InsightsScreen({ host, documentPath, colorScheme, route, initialDocument }: Props) {
  const system = useColorScheme()
  const mode = (colorScheme ?? system) === 'dark' ? 'dark' : 'light'
  const url = useMemo(() => new URL(documentPath, host.apiBaseUrl), [documentPath, host.apiBaseUrl])
  const overview = url.pathname === '/api/dashboard/insights/overview'
  const slug = url.searchParams.get('org')
  const [days, setDays] = useState<(typeof RANGES)[number]>(7)
  // The page's first paint drew the document at its own path; it is read again only when the path, the range or a refresh changes it.
  const [reading, setReading] = useState<{ path: string; value: Reading } | undefined>(() => initialDocument === undefined ? undefined
    : { path: url.pathname + url.search, value: overview ? { overview: insightsOverviewSchema.parse(initialDocument) } : { page: insightsPageSchema.parse(initialDocument) } })
  const [failure, setFailure] = useState<{ path: string; message: string }>()
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(count => count + 1), [])
  const path = useMemo(() => {
    const read = new URL(url)
    // Seven days is the overview's own range, so its document path reads it.
    if (overview && days !== 7) read.searchParams.set('days', String(days))
    return read.pathname + read.search
  }, [url, overview, days])
  useEffect(() => host.subscribeRefresh(retry), [host, retry])
  const served = useRef(initialDocument === undefined ? undefined : url.pathname + url.search)
  useEffect(() => {
    if (served.current === path && attempt === 0) return
    served.current = undefined
    const controller = new AbortController()
    host.request(path, 'GET', undefined, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return
        setReading({ path, value: overview ? { overview: insightsOverviewSchema.parse(value) } : { page: insightsPageSchema.parse(value) } })
        setFailure(undefined)
      })
      .catch(cause => { if (!controller.signal.aborted) setFailure({ path, message: cause instanceof Error ? cause.message : String(cause) }) })
    return () => controller.abort()
  }, [host, path, overview, attempt])
  const colors = dashboardPresentation[mode]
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
      .catch(cause => { if (!controller.signal.aborted) setNumbers({ path: values, failure: cause instanceof Error ? cause.message : String(cause) }) })
    return () => controller.abort()
  }, [host, values, numbersAttempt, attempt])
  const read = values && numbers?.path === values ? numbers : values ? { path: values } : undefined
  const error = failure?.path === path ? failure.message : undefined
  useEffect(() => {
    if ((!shown && !error) || rendered.current) return
    rendered.current = true
    host.rendered?.().catch(cause => setFailure({ path, message: cause instanceof Error ? cause.message : String(cause) }))
  }, [host, path, shown, error])
  const performance = shown && ('overview' in shown ? shown.overview : shown.page).labels.performance
  useEffect(() => { if (performance) host.titled?.({ title: performance }) }, [host, performance])
  const base = `/dashboard/${encodeURIComponent(slug ?? '')}/insights`
  const open = (to: string) => host.openRoute({ to, presentation: 'page' })
  const pageLink = (id: string) => {
    const query = new URLSearchParams()
    for (const name of ['start_date', 'end_date']) { const value = url.searchParams.get(name); if (value) query.set(name, value) }
    return `${base}/${id}${query.size ? `?${query}` : ''}`
  }
  if (!slug) throw new Error('Insights needs the organization in its document path')
  return <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={styles.content}>
    {error ? <Notice colors={colors} message={error} retry={retry} /> : !shown ? <ActivityIndicator /> : 'overview'
      in shown ? <Overview data={shown.overview} days={days} setDays={setDays} open={open} pageLink={pageLink} colors={colors} />
        : <PageView key={path} data={read?.page ?? shown.page} numbers={read && !read.page ? { failure: read.failure, retry: () => setNumbersAttempt(count => count + 1) } : undefined}
          url={url} base={base} route={route} open={open} pageLink={pageLink} colors={colors} />}
  </ScrollView>
}

type Colors = (typeof dashboardPresentation)['light']
type Navigation = { open(to: string): Promise<void>; pageLink(id: string): string }

function Notice({ colors, message, retry }: { colors: Colors; message: string; retry?: () => void }) {
  // The message is the control: tapping it reads again, so the screen writes no wording of its own.
  return <Pressable accessibilityRole="alert" onPress={retry} style={styles.notice}><Text style={{ color: colors.text }}>{message}</Text></Pressable>
}

function Link({ label, onPress, colors, selected, testID }: { label: string; onPress(): void; colors: Colors; selected?: boolean; testID?: string }) {
  return <Pressable accessibilityRole="link" accessibilityState={{ selected }} testID={testID} onPress={onPress} style={[styles.link, selected && { backgroundColor: colors.text }]}>
    <Text style={{ color: selected ? colors.background : colors.text, fontWeight: selected ? '600' : '400' }}>{label}</Text>
  </Pressable>
}

function PageList({ index, current, colors, ...navigation }: { index: InsightsIndex; current?: string; colors: Colors } & Navigation) {
  return <View accessibilityRole="list" testID="insights-pages">
    {index.sections.map(section => <View key={section.id} style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.text }]}>{section.title}</Text>
      {section.pages.map(page => <Link key={page.id} colors={colors} label={page.title} selected={current === page.id}
        testID={`insights-page-${page.id.replace('/', '-')}`} onPress={() => void navigation.open(navigation.pageLink(page.id))} />)}
    </View>)}
  </View>
}

function Overview({ data, days, setDays, open, pageLink, colors }: { data: InsightsOverview; days: number; setDays(days: (typeof RANGES)[number]): void; colors: Colors } & Navigation) {
  const overviewColors = data.presentation[colors === dashboardPresentation.dark ? 'dark' : 'light']
  const label = (range: number) => range === 7 ? data.labels.last_7_days : range === 30 ? data.labels.last_30_days : data.labels.last_365_days
  return <View style={styles.column}>
    <Text accessibilityRole="header" style={[styles.title, { color: overviewColors.text }]}>{data.labels.performance}</Text>
    <Text style={{ color: overviewColors.secondary }}>{data.range.label}</Text>
    <View style={styles.row}>{RANGES.map(range => <Link key={range} colors={overviewColors} label={label(range)} selected={days === range} onPress={() => setDays(range)} />)}</View>
    <View style={styles.row}>{data.summary.map(metric => <Pressable key={`${metric.page}:${metric.key}`} accessibilityRole="link" onPress={() => void open(pageLink(metric.page))}>
      <Figure value={metric.display} label={metric.label} colors={overviewColors} />
    </Pressable>)}</View>
    {data.sections.map(section => <View key={section.id} style={[styles.card, { backgroundColor: overviewColors.card, borderColor: overviewColors.card_border }]}>
      <Text style={[styles.sectionTitle, { color: overviewColors.text }]}>{section.title}</Text>
      <View style={styles.row}>{section.metrics.map(metric => <Pressable key={`${metric.page}:${metric.key}`} accessibilityRole="link" onPress={() => void open(pageLink(metric.page))}>
        <Figure value={metric.display} label={metric.label} colors={overviewColors} />
      </Pressable>)}</View>
      {section.rating_counts?.map(rating => <Text key={rating.label} style={{ color: overviewColors.secondary }}>{rating.count} · {rating.label}</Text>)}
    </View>)}
    {data.recent_issues.length ? <Text style={[styles.sectionTitle, { color: overviewColors.text }]}>{data.labels.recent_issues}</Text> : null}
    {data.recent_issues.map(issue => <Pressable key={issue.id} accessibilityRole="link" onPress={() => void open(pageLink(issue.page))} style={styles.column}>
      <Text style={{ color: overviewColors.text, fontWeight: '600' }}>{issue.author} · {issue.line}</Text>
      {issue.content ? <Text style={{ color: overviewColors.secondary }}>{issue.content}</Text> : null}
    </Pressable>)}
    {data.opportunities.length ? <Text style={[styles.sectionTitle, { color: overviewColors.text }]}>{data.labels.opportunities}</Text> : null}
    {data.opportunities.map(item => <Pressable key={item.id} accessibilityRole="link" onPress={() => void open(item.path)} style={[styles.card, { backgroundColor: overviewColors.card, borderColor: overviewColors.card_border }]}>
      <Text style={{ color: overviewColors.text, fontWeight: '600' }}>{item.title}</Text>
      <Text style={{ color: overviewColors.secondary }}>{item.detail}</Text>
      {item.progress ? <Text style={{ color: overviewColors.secondary }}>{item.progress.label}</Text> : null}
    </Pressable>)}
    <PageList index={data.index} colors={overviewColors} open={open} pageLink={pageLink} />
  </View>
}

function Figure({ value, label, colors }: { value: string; label: string; colors: Colors }) {
  return <View style={styles.figure}>
    <Text style={[styles.figureValue, { color: colors.text }]}>{value}</Text>
    <Text style={{ color: colors.secondary }}>{label}</Text>
  </View>
}

/** `numbers` is a Marketing page's provider read while it is outstanding, or why it failed. */
function PageView({ data, numbers, url, base, route, open, pageLink, colors }: { data: InsightsPage; numbers?: { failure?: string; retry(): void }; url: URL; base: string; route?: string; colors: Colors } & Navigation) {
  const wide = useWindowDimensions().width >= 768
  const [listOpen, setListOpen] = useState(false)
  const [rangeOpen, setRangeOpen] = useState(false)
  const [offeringOpen, setOfferingOpen] = useState(false)
  const query = useMemo(() => route ? new URL(route, url).searchParams : new URLSearchParams(), [route, url])
  const chartable = data.metrics.filter(metric => metric.chartable)
  const [metric, setMetric] = useState(query.get('metric'))
  const selected = chartable.find(candidate => candidate.key === metric) ?? chartable[0]
  const focused = query.get('review')
  useEffect(() => {
    if (Platform.OS === 'web' && focused) globalThis.document?.getElementById(`review-${focused}`)?.scrollIntoView({ block: 'center' })
  }, [focused, data])
  const filterLink = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams()
    for (const name of ['kind', 'location_id', 'currency', 'start_date', 'end_date']) { const value = url.searchParams.get(name); if (value) next.set(name, value) }
    for (const [name, value] of Object.entries(changes)) { if (value === undefined || value === 'all') next.delete(name); else next.set(name, value) }
    return `${url.pathname.replace('/api/dashboard/insights', base)}${next.size ? `?${next}` : ''}`
  }
  const [start, setStart] = useState(data.filters.range.start_date)
  const [end, setEnd] = useState(data.filters.range.end_date)
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && start <= end
  return <View style={[styles.row, { alignItems: 'flex-start' }]} testID={`insights-${url.pathname.split('/').slice(-2).join('-')}`}>
    {wide && data.index ? <View style={styles.aside}><PageList index={data.index} current={url.pathname.split('/').slice(-2).join('/')} colors={colors} open={open} pageLink={pageLink} /></View> : null}
    <View style={[styles.column, { flex: 1, minWidth: 0 }]}>
      <View style={styles.row}>
        <Link colors={colors} label={data.labels.performance} onPress={() => void open(base)} />
        {!wide && data.index ? <Link colors={colors} label={data.labels.pages} onPress={() => setListOpen(!listOpen)} /> : null}
      </View>
      {listOpen && data.index ? <PageList index={data.index} current={url.pathname.split('/').slice(-2).join('/')} colors={colors} open={open} pageLink={pageLink} /> : null}
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{data.title}</Text>
      {data.subtitle ? <Text style={{ color: colors.secondary }}>{data.subtitle}</Text> : null}
      <View style={styles.row}>
        {data.filters.offering ? <Link colors={colors} label={data.filters.offering.label} testID="insights-offering-pill" onPress={() => setOfferingOpen(!offeringOpen)} /> : null}
        <Link colors={colors} label={`${data.filters.range.start_label} → ${data.filters.range.end_label}`} testID="insights-date-range-pill" onPress={() => setRangeOpen(!rangeOpen)} />
      </View>
      {offeringOpen && data.filters.offering ? data.filters.offering.choices.map(choice => <View key={choice.param} style={styles.column}>
        <Text style={{ color: colors.secondary }}>{choice.legend}</Text>
        <View style={styles.row}>{choice.options.map(option => <Link key={option.value} colors={colors} label={option.label} selected={choice.selected === option.value}
          onPress={() => void open(filterLink({ [choice.param]: option.value }))} />)}</View>
      </View>) : null}
      {rangeOpen ? <View style={styles.row}>
        <TextInput accessibilityLabel={data.labels.start_date} value={start} onChangeText={setStart} style={[styles.input, { color: colors.text, borderColor: colors.border }]} />
        <TextInput accessibilityLabel={data.labels.end_date} value={end} onChangeText={setEnd} style={[styles.input, { color: colors.text, borderColor: colors.border }]} />
        <Link colors={colors} label={data.labels.apply} onPress={() => { if (valid) void open(filterLink({ start_date: start, end_date: end })) }} />
      </View> : null}
      {data.note && !data.action ? <Text style={{ color: colors.secondary }}>{data.note}</Text> : null}
      {data.action ? <View style={styles.row}>
        {data.note ? <Text style={{ color: colors.secondary }}>{data.note}</Text> : null}
        <Link colors={colors} label={data.action.label} onPress={() => void open(data.action!.to)} />
      </View> : <>
        <View style={styles.row} testID="insights-metrics">
          {data.metrics.map(candidate => <Pressable key={candidate.key} accessibilityRole={candidate.chartable ? 'button' : 'text'} disabled={!candidate.chartable}
            accessibilityState={{ selected: candidate.key === selected?.key }} onPress={() => setMetric(candidate.key)} testID={`insights-metric-${candidate.key}`}>
            {numbers && !numbers.failure ? <ActivityIndicator style={styles.figure} /> : <Text style={[styles.figureValue, { color: colors.text }]}>{candidate.display}</Text>}
            <Text style={{ color: candidate.key === selected?.key ? colors.text : colors.secondary, textDecorationLine: candidate.chartable ? 'underline' : 'none' }}>{candidate.label}</Text>
          </Pressable>)}
        </View>
        {numbers?.failure ? <Notice colors={colors} message={numbers.failure} retry={numbers.retry} /> : null}
        {selected ? <Chart page={data} metric={selected.key} label={selected.label} colors={colors} /> : null}
        {data.list?.kind === 'reviews' ? <View testID="insights-reviews">
          {data.list.reviews.map(review => <View key={review.id} nativeID={`review-${review.id}`} testID={`insights-review-${review.id}`}
            style={[styles.review, { borderColor: colors.border }, focused === review.id && { backgroundColor: colors.card }]}>
            <Text style={{ color: colors.text, fontWeight: '600' }}>{review.author} · {'★'.repeat(review.rating)}{review.status ? ` · ${review.status}` : ''}</Text>
            <Text style={{ color: colors.secondary }}>{review.line}</Text>
            {review.categories ? <Text style={{ color: colors.secondary }}>{review.categories}</Text> : null}
            {review.title ? <Text style={{ color: colors.text, fontWeight: '600' }}>{review.title}</Text> : null}
            {review.content ? <Text style={{ color: colors.secondary }}>{review.content}</Text> : null}
            {review.private_feedback ? <Text style={{ color: colors.secondary }}>{data.labels.private_feedback}: {review.private_feedback}</Text> : null}
          </View>)}
          {data.list.reviews.length ? null : <Text style={{ color: colors.secondary }}>{data.list.empty}</Text>}
        </View> : data.list ? [data.list, ...data.list.also].map(table => <Table key={table.heading} table={table} colors={colors} />) : null}
      </>}
    </View>
  </View>
}

function Table({ table, colors }: { table: { heading: string; columns: Array<{ label: string }>; rows: Array<{ key: string; label: string; cells: string[] }>; empty: string }; colors: Colors }) {
  return <View accessibilityRole="table" testID="insights-list" style={styles.column}>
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

/** One number over the range: its axis ticks and a bar per day with a value; the page composed every label. */
function Chart({ page, metric, label, colors }: { page: InsightsPage; metric: string; label: string; colors: Colors }) {
  const chart = page.series.charts[metric]!
  const [selected, setSelected] = useState<number>()
  const top = chart.axis.at(-1)!.value || 1
  const at = selected === undefined ? undefined : { date: page.series.dates[selected]!, point: chart.points[selected]! }
  useEffect(() => setSelected(undefined), [metric, page])
  return <View testID="insights-chart" style={[styles.card, { backgroundColor: colors.card, borderColor: colors.card_border }]}>
    <Text style={[styles.sectionTitle, { color: colors.text }]}>{label}</Text>
    <Text style={{ color: colors.secondary, minHeight: 36 }} accessibilityLiveRegion="polite">{at ? `${at.date.label}\n${at.point.display}` : ''}</Text>
    <View style={styles.chart}>
      <View style={styles.axis}>{[...chart.axis].reverse().map(tick => <Text key={tick.value} style={{ color: colors.secondary, fontSize: 11 }}>{tick.label}</Text>)}</View>
      <View style={styles.bars}>
        {page.series.dates.map((date, position) => {
          const point = chart.points[position]!
          return <Pressable key={date.date} accessibilityRole="button" accessibilityLabel={`${date.label}: ${point.display}`} onPress={() => setSelected(position)}
            style={[styles.barSlot, selected === position && { backgroundColor: colors.border }]}>
            {point.value ? <View style={{ width: '70%', height: `${Math.max(point.value / top * 100, 1)}%`, backgroundColor: colors.text, borderTopLeftRadius: 2, borderTopRightRadius: 2 }} /> : null}
          </Pressable>
        })}
      </View>
    </View>
    <View style={styles.row}>
      <Text style={{ color: colors.secondary, fontSize: 11 }}>{page.series.dates[0]?.label}</Text>
      <Text style={{ color: colors.secondary, fontSize: 11 }}>{page.series.dates.at(-1)?.label}</Text>
    </View>
  </View>
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48, maxWidth: 1100, width: '100%', alignSelf: 'center' },
  column: { gap: 16 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' },
  title: { fontSize: 28, fontWeight: '700' },
  section: { marginBottom: 12 },
  sectionTitle: { fontSize: 17, fontWeight: '600', paddingVertical: 8 },
  link: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, minHeight: 36, justifyContent: 'center' },
  figure: { minWidth: 120, gap: 4 },
  figureValue: { fontSize: 24, fontWeight: '700' },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 12 },
  aside: { width: 240, paddingEnd: 16 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, minWidth: 120 },
  review: { borderBottomWidth: 1, paddingVertical: 12, gap: 4 },
  tableRow: { flexDirection: 'row', borderBottomWidth: 1, paddingVertical: 8, gap: 8 },
  cell: { flex: 1 },
  numeric: { textAlign: 'right' },
  chart: { flexDirection: 'row', height: 240, gap: 8 },
  axis: { justifyContent: 'space-between', alignItems: 'flex-end' },
  bars: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', borderBottomWidth: StyleSheet.hairlineWidth },
  barSlot: { flex: 1, height: '100%', alignItems: 'center', justifyContent: 'flex-end' },
  notice: { padding: 24, gap: 12 },
})
