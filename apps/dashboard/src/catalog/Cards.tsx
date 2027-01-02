import { StatusDot } from './OverviewCards'
import React, { useEffect, useRef, useState } from 'react'
import { Image, Platform, Pressable, ScrollView, View } from 'react-native'
import { Figure, Text } from '../Typography'
import { dialogSurface, Modal } from '../Dialog'
import Svg, { Polyline } from 'react-native-svg'
import type { CatalogRow, CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { Avatar, QuietButton } from './Rows'
import { SearchField, SectionHeading, ToggleRow } from '../FormControls'
import { Picture } from '../Picture'
import { ArrowLeft, ChevronRight } from '../Glyphs'
import { ArrowRight, ChevronLeft, Ellipsis, ImagePlus } from '../ScreenGlyphs'
import { MenuPopover } from '../MenuPopover'
import { alpha, useInkScheme, useMessage, type CatalogInk } from './ink'
import { useImage, useLink } from './link'
import { useColumns, type ColumnStep } from '../shell/columns'

type Go = (to: string, replace?: boolean) => void

/** The photos a document opens with, swiped across one to a page, with round previous and next buttons over them and a dot for each photo. */
export function Gallery({ doc, ink }: { doc: CatalogScreenDocument; ink: CatalogInk }) {
  const [width, setWidth] = useState(0)
  const [page, setPage] = useState(0)
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const gallery = doc.gallery
  if (!gallery?.urls.length) return null
  const count = gallery.urls.length
  const turn = (to: number) => { setPage(to); scroller.current?.scrollTo({ x: to * width, animated: true }) }
  const arrow = (to: number, label: string, side: 'left' | 'right', Glyph: typeof ArrowLeft) => <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => turn(to)}
    style={{ position: 'absolute', top: '50%', [side]: 16, marginTop: -16, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.scrim }}>
    <Glyph size={16} color={ink.on_scrim} /></Pressable>
  // The 4:3 frame is drawn in the muted surface from the first paint, as Vue's `bg-elevated` image, so nothing moves when the photos arrive.
  return <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ width: '100%', aspectRatio: gallery.image_ratio ?? 4 / 3, borderRadius: doc.presentation.corner_radius, overflow: 'hidden', backgroundColor: ink.muted }}>
    {width ? <ScrollView ref={scroller} accessibilityLabel={gallery.label} horizontal pagingEnabled showsHorizontalScrollIndicator={false} scrollEventThrottle={16}
      onScroll={event => setPage(Math.round(event.nativeEvent.contentOffset.x / width))}>
      {gallery.urls.map((url, index) => <Image key={url} accessibilityLabel={gallery.label} accessibilityIgnoresInvertColors
        source={{ uri: Platform.OS === 'android' ? gallery.preview_urls?.[index] ?? url : url }} resizeMode="cover"
        style={{ width, height: width / (gallery.image_ratio ?? 4 / 3), backgroundColor: ink.muted }} />)}
    </ScrollView> : null}
    {count > 1 && page > 0 ? arrow(page - 1, gallery.previous_label, 'left', ArrowLeft) : null}
    {count > 1 && page < count - 1 ? arrow(page + 1, gallery.next_label, 'right', ArrowRight) : null}
    {count > 1 ? <View aria-hidden style={{ position: 'absolute', bottom: 12, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 6 }}>
      {gallery.urls.map((url, index) => <View key={url} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: index === page ? ink.on_scrim : alpha(ink.on_scrim, 0.6) }} />)}
    </View> : null}
  </View>
}

/** The picture a document opens with, centred above its rows; as a panel it spans the screen, with the document's title and lead under it. */
export function Artwork({ doc, ink }: { doc: CatalogScreenDocument; ink: CatalogInk }) {
  const image = useImage()
  if (!doc.artwork) return null
  if (doc.artwork_style) return <View style={{ gap: 16 }}>
    <View testID="catalog-artwork" style={{ height: 264, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
      <Image accessibilityIgnoresInvertColors source={image(doc.artwork)} resizeMode="contain" style={{ width: '90%', height: '90%' }} />
    </View>
    <View style={{ gap: 8 }}>
      <Text role="heading" aria-level={1} style={{ color: ink.text, fontSize: 28, lineHeight: 36, fontWeight: '600' as const }}>{doc.title}</Text>
      {doc.lead ? <Text style={{ color: ink.secondary, fontSize: 16, lineHeight: 24 }}>{doc.lead}</Text> : null}
    </View>
  </View>
  return <Image testID="catalog-artwork" accessibilityIgnoresInvertColors source={image(doc.artwork)} resizeMode="contain" style={{ width: 200, height: 200, alignSelf: 'center' }} />
}

/** Guided first-run choices above a catalog. A choice with a menu floats its ••• over its corner, as a tile does. */
export function Intro({ doc, ink, go, press }: { doc: CatalogScreenDocument; ink: CatalogInk; go: Go; press(row: CatalogRow): void }) {
  const link = useLink()
  const [menu, setMenu] = useState('')
  const intro = doc.intro
  if (!intro) return null
  return <View testID="catalog-intro" style={{ gap: doc.presentation.gap }}>
    {intro.icon ? <Picture name={intro.icon} size={36} color={ink.text} /> : null}
    {intro.title ? <Text accessibilityRole={intro.heading ? undefined : 'header'} style={{ color: intro.heading ? ink.secondary : ink.text, fontSize: intro.heading ? 16 : 24, fontWeight: intro.heading ? '400' : '600' }}>{intro.title}</Text> : null}
    {intro.heading ? <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 18, fontWeight: '600' }}>{intro.heading}</Text> : null}
    {intro.rows_label ? <SectionHeading label={intro.rows_label} ink={ink} /> : null}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: doc.presentation.gap }}>
      {intro.rows.map(choice => {
        // What a connection gives, as Vue's list: a line with its picture beside it. A choice that opens something is a card.
        if (!choice.to && (choice.icon || choice.avatar)) return <View key={choice.id} testID={`catalog-${choice.id}`} style={{ width: '100%', flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
          {choice.avatar ? <Avatar image={choice.image} label={choice.label} size={choice.image_size ?? 48} ink={ink} /> : <Picture name={choice.icon!} size={24} color={ink.text} />}
          <View style={{ flex: 1 }}>
            <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{choice.label}</Text>
            {choice.summary ? <Text style={{ color: ink.secondary, fontSize: 15, lineHeight: 22 }}>{choice.summary}</Text> : null}
          </View>
        </View>
        const card = <Pressable testID={`catalog-${choice.id}`} accessibilityLabel={choice.label} disabled={!choice.to}
          {...link(choice.to, () => choice.to && go(choice.to))}
          style={{ flexGrow: 1, padding: 16, paddingRight: choice.menu ? 64 : 16, gap: 6, borderRadius: doc.presentation.corner_radius, backgroundColor: ink.card }}>
          {choice.icon ? <Picture name={choice.icon} size={28} color={ink.text} /> : null}
          <Text style={{ color: ink.text, fontWeight: '600', fontSize: doc.presentation.title_size }}>{choice.label}</Text>
          {choice.summary ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{choice.summary}</Text> : null}
        </Pressable>
        if (!choice.menu || !choice.menu_label) return <View key={choice.id} style={{ flexGrow: 1, flexBasis: 240 }}>{card}</View>
        return <View key={choice.id} style={{ flexGrow: 1, flexBasis: 240, zIndex: menu === choice.id ? 2 : 0 }}>
          {card}
          <View style={{ position: 'absolute', top: 12, right: 12 }}>
            <Pressable testID={`catalog-${choice.id}-menu`} accessibilityRole="button" accessibilityLabel={choice.menu_label} aria-expanded={menu === choice.id} onPress={() => setMenu(menu === choice.id ? '' : choice.id)}
              style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' }}>
              <Ellipsis size={20} color={ink.text} /></Pressable>
            {menu === choice.id ? <MenuPopover ink={ink} choices={choice.menu} testID={`catalog-${choice.id}-menu`} top={44}
              choose={entry => { setMenu(''); if (entry.action) press({ ...choice, action: entry.action }); else if (entry.to) go(entry.to) }} /> : null}
          </View>
        </View>
      })}
    </View>
  </View>
}

/** The document's search box, focused where the reader opened it. The query narrows the tiles; the document keeps the cards it filters. */
export function SearchBox({ doc, ink, query, setQuery, close }: { doc: CatalogScreenDocument; ink: CatalogInk; query: string; setQuery(value: string): void; close(): void }) {
  if (!doc.search) return null
  const { label, close_label } = doc.search
  return <SearchField label={label} value={query} setValue={setQuery} ink={ink} autoFocus={Boolean(close_label)} close={close_label ? { label: close_label, action: close } : undefined} />
}

/** Image tiles, one per card, for a catalog that shows places or sites as a grid. */
export function Tiles({ doc, layout, ink, query, go, route, reportError }: { doc: CatalogScreenDocument; layout: NonNullable<CatalogScreenDocument['card_layout']>; ink: CatalogInk; query: string; go: Go; route?: string; reportError: DashboardHost['reportError'] }) {
  const link = useLink()
  const image = useImage()
  const [width, setWidth] = useState(0)
  const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set())
  // Columns by the grid's own width, as Airbnb's listings: every tile the same size, the last row left as it falls. Portrait tiles are narrower, three
  // across from a tablet's width as Vue's page cards. On the web the page's CSS sizes them, so the tiles draw in the first frame.
  const steps: ColumnStep[] = layout.image_ratio < 1 ? [[0, 2], [560, 3]] : [[0, 2], [720, 3], [1100, 4], [1480, 5]]
  const web = useColumns('tiles', 24, steps)
  const needle = query.trim().toLocaleLowerCase()
  const cards = (doc.cards ?? []).filter(card => !needle || card.search_text?.toLocaleLowerCase().includes(needle))
  if (!cards.length) return doc.search && needle && doc.cards?.length ? <Text accessibilityRole="alert" style={{ color: ink.secondary }}>{doc.search.empty_label}</Text> : null
  // The tile whose screen is open beside the grid is marked as Vue's selector: the raised ground with the accent bar at its start.
  const [here, queryString] = (route ?? '').split('?')
  const asked = new URLSearchParams(queryString)
  const destinations = cards.map(card => {
    if (!card.to) throw new Error('A catalog card has no destination')
    const [path, query] = card.to.split('?')
    const scope = [...new URLSearchParams(query)]
    return here === path || here?.startsWith(path + '/')
      ? scope.every(([key, value]) => asked.get(key) === value) ? scope.length : -1
      : -1
  })
  const selected = Math.max(...destinations)
  const pill = { position: 'absolute', top: 12, left: 12, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999,
    backgroundColor: ink.card, boxShadow: [{ offsetX: 0, offsetY: 1, blurRadius: 4, spreadDistance: 0, color: alpha(ink.shadow, 0.18) }] } as const
  const pillContent = (badge: NonNullable<typeof cards[number]['badge']>) => <>
    <StatusDot tone={badge.tone} ink={ink} />
    <Text style={{ color: ink.text, fontSize: 13, lineHeight: 18, fontWeight: '500' as const }}>{badge.label}</Text>
  </>
  const columns = steps.findLast(([from]) => width >= from)![1]
  const size = (width - 24 * (columns - 1)) / columns
  return <View testID="catalog-grid" {...web?.grid} onLayout={web ? undefined : event => setWidth(event.nativeEvent.layout.width)} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24 }}>
    {web || width ? cards.map((card, index) => {
      const active = selected >= 0 && destinations[index] === selected
      const badge = card.badge
      const imageKey = card.image ? `${card.id}:${card.image}` : card.id
      const imageFailed = failedImages.has(imageKey)
      // The status sits over the cover, as Airbnb's listings: a white pill led by a dot in its tone, read as part of the tile. A status that names a
      // step to take opens that step itself, so it is drawn beside the tile's own link rather than inside it, and the tile still opens the listing.
      return <View key={card.id} {...web?.cell} style={{ width: web ? undefined : size }}>
      <Pressable testID={`selector-item-${card.id}`} accessibilityLabel={[card.label, card.summary, badge?.label].filter(Boolean).join(' ')} aria-current={active ? 'page' : undefined}
        {...link(card.to!, () => go(card.to!))} style={{ gap: 8, ...active ? { backgroundColor: ink.muted, borderRadius: 16, borderLeftWidth: 3, borderLeftColor: ink.accent, paddingBottom: 8 } : {} }}>
        {/* The status sits over the cover, as Airbnb's listings: a white pill led by a dot in its tone. */}
        <View style={{ width: '100%', aspectRatio: layout.image_ratio }}>
          {card.image && !imageFailed ? <Image accessibilityIgnoresInvertColors source={image(card.image)} resizeMode={card.image_fit ?? 'cover'}
            onError={({ nativeEvent }) => {
              setFailedImages(current => current.has(imageKey) ? current : new Set(current).add(imageKey))
              if (Platform.OS !== 'web') void reportError(new Error('Native image failed to load'), 'Dashboard screen', {
                kind: 'image_load_failure', surface: 'catalog', resource_type: 'listing', resource_id: card.id, reason: nativeEvent.error,
              })
            }}
            style={{ width: '100%', height: '100%', borderRadius: 16, backgroundColor: ink.muted }} />
            : <View style={{ width: '100%', height: '100%', borderRadius: 16, backgroundColor: ink.muted, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              <ImagePlus size={28} color={ink.secondary} />
              {layout.missing_image_label ? <Text style={{ color: ink.secondary, fontSize: 13 }}>{layout.missing_image_label}</Text> : null}
            </View>}
          {badge && !badge.to && !badge.dot_only ? <View style={pill}>{pillContent(badge)}</View> : null}
        </View>
        {card.eyebrow ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{card.eyebrow}</Text> : null}
        {/* A home's booking status is its dot alone, beside its name, as on its Listing status. */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {badge?.dot_only ? <StatusDot booking tone={badge.tone} ink={ink} /> : null}
          <Text numberOfLines={2} style={{ flexShrink: 1, color: ink.text, fontWeight: '600', fontSize: doc.presentation.title_size }}>{card.label}</Text>
        </View>
        {card.summary ? <Text numberOfLines={2} style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{card.summary}</Text> : null}
      </Pressable>
      {badge?.to ? <Pressable testID={`selector-badge-${card.id}`} {...link(badge.to, () => go(badge.to!))} style={{ ...pill, left: 12 + (active ? 3 : 0) }}>{pillContent(badge)}</Pressable> : null}
      </View>
    }) : null}
  </View>
}

/**
 * A card's bars, as Airbnb's: one width with rounded tops, what is still to come pale and outlined. A chart without labels is one period's sources side by side under the
 * card's total; a full one draws a line at each step of the axis down its right edge, and under it the periods in one row between the arrows, the chosen one filled. Pressing a bar opens its period.
 */
function Chart({ chart, ink, dark, go }: { chart: NonNullable<CatalogRow['chart']>; ink: CatalogInk; dark: boolean; go: Go }) {
  const link = useLink()
  const [width, setWidth] = useState(0)
  // Zero sits at the chart's bottom unless a bar falls below it: what came in rises from the zero line, what went out hangs under it in the full accent.
  const zero = chart.zero ?? 100
  const column = (bar: NonNullable<CatalogRow['chart']>['bars'][number]) => <View style={{ flex: 1, width: '100%' }}>
    <View style={{ height: `${zero}%`, justifyContent: 'flex-end' }}>
      <View style={{ height: `${bar.height / zero * 100}%`, flexDirection: 'column-reverse' }}>
        {bar.segments.map((segment, part) => <View key={part} style={{ height: `${segment.height}%`, backgroundColor: dark ? segment.dark : segment.light,
          ...(segment.outlined ? { borderWidth: 1, borderBottomWidth: 0, borderColor: ink.accent } : {}),
          ...(part === bar.segments.length - 1 ? { borderTopLeftRadius: 8, borderTopRightRadius: 8 } : {}) }} />)}
      </View>
    </View>
    {zero < 100 ? <View style={{ height: `${100 - zero}%` }}>
      {bar.below ? <View style={{ height: `${bar.below / (100 - zero) * 100}%`, borderBottomLeftRadius: 8, borderBottomRightRadius: 8, backgroundColor: ink.accent }} /> : null}
    </View> : null}
  </View>
  if (!chart.bars.some(bar => bar.label)) return <View accessibilityElementsHidden aria-hidden style={{ flexDirection: 'row', justifyContent: 'center', height: chart.height, gap: chart.gap }}>
    {chart.bars.map((bar, index) => <View key={index} style={{ flex: 1, maxWidth: 64, height: '100%' }}>{column(bar)}</View>)}
  </View>
  const PERIODS = 48, ARROW = 28
  const plot = chart.height - PERIODS
  // Too narrow for every bar's label, the chart shows five around the selected bar, as Vue's did below 640 px.
  const chosen = Math.max(0, chart.bars.findIndex(bar => bar.selected))
  const narrow = width > 0 && width < chart.bars.length * 48 && chart.bars.length > 5
  const first = narrow ? Math.max(0, Math.min(chart.bars.length - 5, chosen - 3)) : 0
  const shown = narrow ? chart.bars.slice(first, first + 5) : chart.bars
  const step = (to: string | undefined, label: string | undefined, Glyph: typeof ChevronLeft) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={!to} {...(to ? link(to, () => go(to)) : {})} style={{ height: PERIODS, minWidth: ARROW, alignItems: 'center', justifyContent: 'center' }}>
      <Glyph size={18} color={!to ? ink.disabled : ink.text} /></Pressable>
  // Each line's unbroken runs of points: a period with none breaks it, and from `dashed_from` it goes on dashed.
  const runs = (line: NonNullable<typeof chart.lines>[number]) => {
    const drawn: Array<{ dashed: boolean; points: string[] }> = []
    shown.slice(1).forEach((_, index) => {
      const at = first + index, from = line.points[at], to = line.points[at + 1]
      if (from == null || to == null) return
      const dashed = line.dashed_from !== undefined && at >= line.dashed_from
      const start = `${index * 100 + 50},${100 - from}`, end = `${index * 100 + 150},${100 - to}`
      const last = drawn.at(-1)
      if (last && last.dashed === dashed && last.points.at(-1) === start) last.points.push(end)
      else drawn.push({ dashed, points: [start, end] })
    })
    return drawn
  }
  return <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ flexDirection: 'row' }}>
    <View style={{ paddingTop: plot, marginLeft: -8 }}>{step(chart.previous_to, chart.previous_label, ChevronLeft)}</View>
    <View role="group" aria-label={chart.label} style={{ flex: 1, flexDirection: 'row', height: chart.height, gap: chart.lines ? 0 : chart.gap }}>
      {/* A line at each step of the axis, and at zero when the axis goes below it. */}
      {[...(chart.ticks ?? []).map((_, index, ticks) => index / (ticks.length - 1)), ...(chart.zero === undefined ? [] : [chart.zero / 100])].map((at, index) =>
        <View key={index} aria-hidden pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: plot * at, height: 1, backgroundColor: ink.border }} />)}
      {/* A comparison's lines run over the shown periods' columns, from each period's middle. */}
      {chart.lines ? <Svg pointerEvents="none" aria-hidden width="100%" height={plot} viewBox={`0 0 ${shown.length * 100} 100`} preserveAspectRatio="none" style={{ position: 'absolute', left: 0, top: 0 }}>
        {chart.lines.map(line => runs(line).map((run, index) => <Polyline key={`${line.label}-${index}`} points={run.points.join(' ')} fill="none" stroke={dark ? line.dark : line.light} strokeWidth={3}
          {...(run.dashed ? { strokeDasharray: '6 5' } : {})} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />))}
      </Svg> : null}
      {shown.map((bar, index) => {
        const nav = bar.to ? link(bar.to, () => go(bar.to!)) : {}
        return <Pressable key={index} accessibilityLabel={bar.spoken ?? bar.label} aria-pressed={Boolean(bar.selected)} disabled={!bar.to} {...nav} style={{ flex: 1, minWidth: 0, alignItems: 'center' }}>
          <View style={{ height: plot, width: '100%' }}>{column(bar)}
            {/* The chosen period of a comparison is a line up the chart, with each year's point on it; a period with no neighbour to draw a line to is a point of its own. */}
            {chart.lines ? <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: '50%', width: 1, ...(bar.selected ? { backgroundColor: ink.secondary } : {}) }}>
              {chart.lines.map(line => { const at = first + index, point = line.points[at]
                return point == null || !bar.selected && (line.points[at - 1] != null || line.points[at + 1] != null) ? null
                  : <View key={line.label} style={{ position: 'absolute', left: -6, bottom: `${point}%`, marginBottom: -6, width: 13, height: 13, borderRadius: 7, borderWidth: 2, borderColor: ink.background, backgroundColor: dark ? line.dark : line.light }} /> })}
            </View> : null}
          </View>
          {/* A period's name is wider than its bar on a phone, so it is centred under the bar and may pass its edges. */}
          <View pointerEvents="none" style={{ height: PERIODS, width: 64, alignItems: 'center', justifyContent: 'center' }}>
            <View style={bar.selected ? { backgroundColor: ink.text, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 7 } : null}>
              <Text style={{ color: bar.selected ? ink.background : ink.secondary, fontSize: 13, lineHeight: 18, fontWeight: '500' as const }}>{bar.label}</Text>
            </View>
          </View>
        </Pressable>
      })}
    </View>
    <View style={{ marginLeft: 8, alignItems: 'flex-end' }}>
      {/* Each amount is centred on its own line. */}
      <View aria-hidden style={{ height: plot + 16, marginVertical: -8, justifyContent: 'space-between', alignItems: 'flex-end' }}>
        {chart.ticks?.map((tick, index) => <Text key={index} style={{ color: ink.secondary, fontSize: 12, lineHeight: 16 }}>{tick}</Text>)}
      </View>
      {step(chart.next_to, chart.next_label, ChevronRight)}
    </View>
  </View>
}

/** A card, a banner or an offer: Blawby's summary cards, each linking on or opening its steps. */
export function Cards({ doc, ink, go, action, busy }: { doc: CatalogScreenDocument; ink: CatalogInk; go: Go; action?(row: CatalogRow): void; busy?: boolean }) {
  const link = useLink()
  const image = useImage()
  const scheme = useInkScheme()
  const [opened, setOpened] = useState<string>()
  if (doc.card_layout || !doc.cards?.length) return null
  const dialog = doc.cards.find(card => card.id === opened)?.dialog
  const shown = doc.cards.find(card => card.id === opened)
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: doc.presentation.gap }}>
    {doc.cards.map(card => {
      const press = () => {
        if (card.dialog) setOpened(opened === card.id ? undefined : card.id)
        else if (card.action) action?.(card)
        else if (card.to) go(card.to)
      }
      const unavailable = busy && Boolean(card.action && !card.dialog)
      const nav = card.dialog || card.action ? { role: 'button' as const, onPress: press } : link(card.to, press)
      if (card.stat_card) return <View key={card.id} testID="profile-stat-card" style={{ width: '100%', flexDirection: 'row', alignItems: 'center', padding: 24, borderRadius: 24, backgroundColor: ink.card, boxShadow: [{ offsetX: 0, offsetY: 6, blurRadius: 20, color: alpha(ink.shadow, 0.12) }] }}>
        <View style={{ flex: 1, alignItems: 'center', gap: 12 }}>
          <View><Avatar image={card.image} label={card.label} size={96} ink={ink} />
            {card.stat_card.verified ? <View style={{ position: 'absolute', bottom: 0, right: -4, borderRadius: 20, padding: 6, backgroundColor: ink.accent }}><Picture name="i-lucide-shield-check" size={20} color={ink.on_scrim} /></View> : null}
          </View>
          <Text style={{ color: ink.text, fontSize: 25, fontWeight: '700', textAlign: 'center' }}>{card.label}</Text>
        </View>
        {card.stat_card.figures.length ? <View style={{ flex: 0.7, marginLeft: 24 }}>{card.stat_card.figures.map((figure, index) => <View key={figure.label} testID={`profile-figure-${index}`} style={{ paddingVertical: 12, borderTopWidth: index ? 1 : 0, borderColor: ink.border }}>
          <Text style={{ color: ink.text, fontSize: 25, fontWeight: '700' }}>{figure.value}</Text><Text style={{ color: ink.secondary, fontSize: 12 }}>{figure.label}</Text>
        </View>)}</View> : null}
      </View>
      // The card's edge is the document's shadow and border, as Vue's summary cards drew it.
      const p = doc.presentation
      const edge = { borderRadius: p.corner_radius, backgroundColor: ink.card, borderWidth: p.card_border_width, borderColor: ink.card_border,
        boxShadow: [{ offsetX: 0, offsetY: p.shadow_offset_y, blurRadius: p.shadow_radius, color: alpha(ink.shadow, p.shadow_opacity) }] }
      if ((card.card_style === 'banner' || card.card_style === 'offer') && !card.eyebrow && !card.value && (card.to || card.action || card.dialog)) return <Pressable key={card.id}
        testID={card.dialog ? `offer-${card.id}` : `dashboard-menu-${card.id}`} accessibilityLabel={card.label} disabled={unavailable} {...nav}
        style={{ width: '100%', flexDirection: 'row', alignItems: 'center', gap: p.gap, padding: 20, borderRadius: 16, backgroundColor: card.filled ? ink.muted : ink.card }}>
        {card.image ? <Image accessibilityIgnoresInvertColors source={image(card.image)} resizeMode="contain" style={{ width: card.image_size, height: card.image_size }} />
          : card.icon ? <Picture name={card.icon} size={24} color={ink.text} /> : null}
        <View style={{ flex: 1 }}>
          <Text style={{ color: ink.text, fontWeight: '600', fontSize: p.title_size }}>{card.label}</Text>
          {card.summary ? <Text style={{ color: ink.secondary, fontSize: p.body_size }}>{card.summary}</Text> : null}
        </View>
        {card.filled ? null : <ChevronRight size={20} color={ink.secondary} />}
      </Pressable>
      if (card.card_style === 'banner' || card.card_style === 'offer') {
        const banner = card.card_style === 'banner'
        const content = <>
          {card.avatar ? <Avatar image={card.image} label={card.label} size={card.image_size ?? 80} ink={ink} /> : card.image ? <Image accessibilityIgnoresInvertColors source={image(card.image)} resizeMode="contain"
            style={banner ? { width: '100%', height: card.image_size ?? 116, backgroundColor: ink.muted } : { width: card.image_size ?? 80, height: card.image_size ?? 80, ...(card.avatar ? { borderRadius: (card.image_size ?? 80) / 2 } : {}) }} /> : null}
          <View style={{ flex: 1, gap: 6, padding: 16 }}>
            {card.eyebrow ? <Text style={{ color: ink.secondary, fontSize: p.body_size }}>{card.eyebrow}</Text> : null}
            <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: p.title_size }}>{card.label}</Text>
            {card.summary ? <Text style={{ color: ink.secondary, fontSize: p.body_size }}>{card.summary}</Text> : null}
            {card.value ? <Text style={{ color: ink.text, fontSize: p.body_size, fontWeight: '600' }}>{card.value}</Text> : null}
            {card.badge?.dot_only ? <View accessible accessibilityLabel={card.badge.label}><StatusDot booking tone={card.badge.tone} ink={ink} /></View> : card.badge ? <Text style={{ color: ink.accent, fontSize: p.body_size }}>{card.badge.label}</Text> : null}
            {card.lines?.map(line => <Text key={line} style={{ color: ink.secondary, fontSize: p.body_size }}>{line}</Text>)}
            {card.open_label ? <Pressable testID={`dashboard-menu-${card.id}-open`} disabled={unavailable} {...nav}
              style={{ alignSelf: 'flex-start', padding: 10, borderWidth: 1, borderColor: ink.border, borderRadius: 8 }}>
              <Text style={{ color: ink.text, fontWeight: '500' }}>{card.open_label}</Text>
            </Pressable> : null}
          </View>
        </>
        const box = { ...edge, flexDirection: banner ? 'column' as const : 'row-reverse' as const, alignItems: banner ? 'stretch' as const : 'center' as const,
          ...(banner ? { flexGrow: 1, flexBasis: 245, overflow: 'hidden' as const } : { width: '100%' as const, paddingEnd: 12 }) }
        const testID = card.dialog ? `offer-${card.id}` : `dashboard-menu-${card.id}`
        return card.open_label || !(card.to || card.action || card.dialog) ? <View key={card.id} testID={testID} style={box}>{content}</View>
          : <Pressable key={card.id} testID={testID} accessibilityLabel={[card.eyebrow, card.label, card.summary, card.value].filter(Boolean).join(' ')} disabled={unavailable} {...nav} style={box}>{content}</Pressable>
      }
      const dark = scheme === 'dark'
      // A card's legend: each line led by a dot in its part's colour, with its amount at the end.
      const legend = (margin: number) => card.columns?.length ? <View style={{ marginVertical: margin }}><ValueRows rows={card.columns} ink={ink} dark={dark} /></View> : null
      if (card.card_style === 'summary') return <View key={card.id} testID={`dashboard-menu-${card.id}`} style={{ width: '100%', padding: p.card_padding, ...edge }}>
        <Text accessibilityRole="header" style={{ textAlign: 'center', color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '600' as const }}>{card.label}</Text>
        {card.value ? <Text style={{ marginTop: 12, textAlign: 'center', color: ink.text, fontSize: 36, lineHeight: 40, letterSpacing: -0.9, fontWeight: '600' as const }}>{card.value}</Text> : null}
        {card.summary ? <Text style={{ marginTop: 8, textAlign: 'center', color: ink.secondary, fontSize: 12, lineHeight: 16 }}>{card.summary}</Text> : null}
        {card.chart ? <View style={{ marginTop: 20 }}><Chart chart={card.chart} ink={ink} dark={dark} go={go} /></View> : null}
        {legend(20)}
        {card.open_label && card.to ? <QuietButton testID={`dashboard-menu-${card.id}-open`} label={card.open_label} ink={ink} pressable={link(card.to, () => go(card.to!))} /> : null}
      </View>
      // A report's chart stands on the page under its heading; what it is made of, and its switch, are the card under it.
      if (card.card_style === 'report' && card.chart) return <View key={card.id} testID={`dashboard-menu-${card.id}`} style={{ width: '100%', gap: 20, marginTop: 12 }}>
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" aria-level={2} style={{ color: ink.text, fontWeight: '600', fontSize: doc.presentation.title_size + 3, lineHeight: 28 }}>{card.label}</Text>
          {card.summary ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{card.summary}</Text> : null}
          {card.value ? <Text style={{ color: ink.text, fontWeight: '600', fontSize: doc.presentation.value_size }}>{card.value}</Text> : null}
        </View>
        <Chart chart={card.chart} ink={ink} dark={dark} go={go} />
        {card.columns?.length || card.switch_link ? <View style={{ padding: p.card_padding, gap: p.gap, ...edge }}>
          {legend(4)}
          {card.switch_link ? <View style={{ borderTopWidth: 1, borderColor: ink.border }}><ToggleRow label={card.switch_link.label} hint={card.switch_link.hint} value={card.switch_link.value} setValue={() => go(card.switch_link!.to)} ink={ink} last /></View> : null}
        </View> : null}
      </View>
      const box = { flexGrow: 1, flexBasis: p.minimum_card_width, minHeight: p.card_height, padding: p.card_padding, gap: p.gap,
        ...edge }
      const content = <>
        {card.leading_icon && card.icon ? <Picture name={card.icon} size={28} color={ink.text} /> : null}
        <Text style={{ color: ink.text, fontWeight: '600', fontSize: doc.presentation.title_size }}>{card.label}</Text>
        {card.summary ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{card.summary}</Text> : null}
        <View>
          {/* A card's total sits under its summary; without a total its photos, picture or icon follow the summary. */}
          {card.value && card.value_style !== 'figure' ? <Text style={{ color: ink.text, fontWeight: '600', fontSize: doc.presentation.value_size }}>{card.value}</Text> : null}
          {card.value ? null : card.photos?.length && doc.card_image_size ? <View style={{ flexDirection: 'row' }}>
              {card.photos.slice(0, 3).map((photo, index) => <Image key={photo + index} accessibilityIgnoresInvertColors source={{ uri: photo }}
                style={{ width: doc.card_image_size, height: doc.card_image_size, borderRadius: 12, marginLeft: index ? -12 : 0, borderWidth: 2, borderColor: ink.card }} />)}
              {card.photos.length > 3 ? <View style={{ width: doc.card_image_size, height: doc.card_image_size, borderRadius: 12, marginLeft: -12, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.background }}>
                <Text style={{ color: ink.text, fontWeight: '600' }}>+{card.photos.length - 3}</Text></View> : null}
            </View>
              : card.image && doc.card_image_size ? <Image accessibilityIgnoresInvertColors source={image(card.image)} resizeMode={card.image_fit === 'contain' ? 'contain' : 'cover'}
                  style={{ width: doc.card_image_size, height: doc.card_image_size }} />
                  : card.icon && !card.leading_icon ? <Picture name={card.icon} size={28} color={ink.secondary} /> : null}
        </View>
        {legend(card.value ? 12 : 0)}
        {/* A figure card ends in its value in large type, as Airbnb's Menu Earnings. */}
        {card.value && card.value_style === 'figure' ? <Figure testID={`dashboard-menu-${card.id}-figure`} style={{ marginTop: 'auto', color: ink.text, fontSize: 32, lineHeight: 40, fontWeight: '700' as const }}>{card.value}</Figure> : null}
        {card.details?.map(details => <CardDetails key={details.label} details={details} ink={ink} dark={dark} go={go} />)}
        {card.switch_link ? <ToggleRow label={card.switch_link.label} hint={card.switch_link.hint} value={card.switch_link.value} setValue={() => go(card.switch_link!.to)} ink={ink} last /> : null}
      </>
      // A card that opens nothing is not a button, so a chart's own bars inside it stay pressable.
      return card.to || card.dialog ? <Pressable key={card.id} testID={`dashboard-menu-${card.id}`} accessibilityLabel={card.label} disabled={unavailable} {...nav} style={box}>{content}</Pressable>
        : <View key={card.id} testID={`dashboard-menu-${card.id}`} style={box}>{content}</View>
    })}
    <Modal visible={Boolean(dialog)} transparent animationType="fade" onRequestClose={() => setOpened(undefined)}>
      {dialog && shown ? <Pressable accessibilityLabel={dialog.title} onPress={() => setOpened(undefined)} style={{ flex: 1, justifyContent: 'center', padding: 16, backgroundColor: ink.scrim }}>
        <View role="dialog" accessibilityLabel={dialog.title} accessibilityViewIsModal style={{ ...dialogSurface(ink), gap: 16 }}>
          <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 20 }}>{dialog.title}</Text>
          {dialog.steps.map(step => {
            return <View key={step.label} style={{ flexDirection: 'row', gap: 12 }}>
              {step.icon ? <Picture name={step.icon} size={24} color={ink.text} /> : null}
              <View style={{ flex: 1 }}>
                <Text style={{ color: ink.text, fontWeight: '600' }}>{step.label}</Text>
                <Text style={{ color: ink.secondary }}>{step.detail}</Text>
              </View>
            </View>
          })}
          <Pressable {...link(dialog.action.to, () => { setOpened(undefined); go(dialog.action.to) })}
            style={{ padding: 14, borderRadius: 8, backgroundColor: ink.text, alignItems: 'center' }}>
            <Text style={{ color: ink.background, fontWeight: '600' }}>{dialog.action.label}</Text></Pressable>
          <Text style={{ color: ink.secondary, textAlign: 'center' }}>{dialog.price_line}</Text>
        </View>
      </Pressable> : <View />}
    </Modal>
  </View>
}

/** The prompt to install the web app, shown only while the browser can install it. */
export function InstallPrompt({ prompt, presentation, host, ink }: {
  prompt: NonNullable<CatalogScreenDocument['install_prompt']>; presentation: CatalogScreenDocument['presentation']; host: DashboardHost; ink: CatalogInk
}) {
  const say = useMessage()
  const [available, setAvailable] = useState(false)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    const read = () => setAvailable(Boolean(host.install?.available()))
    read()
    return host.install?.subscribe(read)
  }, [host])
  if (!available) return null
  return <View testID="pwa-install-banner" style={{ flexDirection: 'row', alignItems: 'center', gap: presentation.gap, padding: 20, borderRadius: 16, backgroundColor: ink.card }}>
    <Image accessibilityIgnoresInvertColors source={{ uri: prompt.image }} resizeMode="contain" style={{ width: prompt.image_size, height: prompt.image_size }} />
    <View style={{ flex: 1 }}>
      <Text style={{ color: ink.text, fontWeight: '600', fontSize: presentation.title_size }}>{prompt.label}</Text>
      <Text style={{ color: ink.secondary, fontSize: presentation.body_size }}>{prompt.detail}</Text>
      {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    </View>
    <Pressable testID="pwa-install-button" accessibilityRole="button" onPress={() => host.install!.prompt().catch(cause => setFailure(say(cause)))}
      style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text }}><Text style={{ color: ink.background }}>{prompt.button_label}</Text></Pressable>
  </View>
}

/** A shareable link: open it, or copy it. */
export function LinkCards({ doc, host, ink }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk }) {
  const anchor = useLink()
  const [copied, setCopied] = useState<string>()
  const [failed, setFailed] = useState<string>()
  if (!doc.link_cards?.length) return null
  return <>{doc.link_cards.map(link => <View key={link.id} testID="product-public-link" style={{ gap: 8, ...(link.labelled ? { flexDirection: 'row' as const, alignItems: 'center' as const } : {}) }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', ...(link.labelled ? { flex: 1 } : {}) }}>{link.title}</Text>
    {link.labelled ? null : <Text selectable style={{ color: ink.text, padding: 12, borderRadius: 8, backgroundColor: ink.card }}>{link.url}</Text>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <Pressable {...anchor(link.url, () => void host.openRoute({ to: link.url, presentation: 'external' }))} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.card }}>
        <Text style={{ color: ink.text }}>{link.open_label}</Text></Pressable>
      <Pressable accessibilityRole="button" onPress={() => {
        setFailed(undefined)
        if (!host.clipboard) { setFailed(link.url); return }
        host.clipboard.write(link.url).then(() => setCopied(link.url), () => setFailed(link.url))
      }} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.card }}>
        <Text style={{ color: ink.text }}>{copied === link.url ? link.copied_label : link.copy_label}</Text></Pressable>
    </View>
    {failed === link.url ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{link.copy_error}</Text> : null}
  </View>)}</>
}

/** Problems the server found with a group of the document, above everything else. */
export function Issues({ doc, ink }: { doc: CatalogScreenDocument; ink: CatalogInk }) {
  return <>{doc.issues?.map(issue => <View key={issue.group} accessibilityRole="alert" style={{ padding: 12, gap: 2, borderRadius: 8, borderWidth: 1, borderColor: ink.accent }}>
    <Text style={{ color: ink.accent, fontWeight: '600' }}>{issue.title}</Text>
    <Text style={{ color: ink.text }}>{issue.detail}</Text>
  </View>)}</>
}

export function FooterLinks({ doc, ink, go }: { doc: CatalogScreenDocument; ink: CatalogInk; go: Go }) {
  const link = useLink()
  if (!doc.footer_links?.length) return null
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: doc.presentation.gap }}>
    {doc.footer_links.map(footer => <Pressable key={footer.to} {...link(footer.to, () => go(footer.to))}>
      <Text style={{ color: ink.text, textDecorationLine: 'underline', fontSize: doc.presentation.body_size }}>{footer.label}</Text></Pressable>)}
  </View>
}

export function PrimaryAction({ doc, ink, go }: { doc: CatalogScreenDocument; ink: CatalogInk; go: Go }) {
  const link = useLink()
  const action = doc.primary_action
  if (!action) return null
  return <Pressable testID={`catalog-${action.id}`} accessibilityLabel={action.label} disabled={!action.to} {...link(action.to, () => action.to && go(action.to))}
    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', padding: 12, borderRadius: 8, backgroundColor: ink.card }}>
    {action.icon ? <Picture name={action.icon} size={20} color={ink.text} /> : null}<Text style={{ color: ink.text }}>{action.label}</Text></Pressable>
}

function CardDetails({ details, ink, dark, go }: { details: NonNullable<CatalogRow['details']>[number]; ink: CatalogInk; dark: boolean; go: Go }) {
  const link = useLink()
  const [expanded, setExpanded] = useState(false)
  return <View style={{ borderTopWidth: 1, borderColor: ink.border, paddingTop: 16, gap: 20 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => setExpanded(value => !value)} style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ color: ink.text, fontWeight: '600' }}>{details.label}</Text><Text style={{ color: ink.text }}>{expanded ? '⌃' : '⌄'}</Text></Pressable>
    {expanded ? <ValueRows rows={details.rows} ink={ink} dark={dark} /> : null}
    {expanded && details.link ? <Pressable {...link(details.link.to, () => go(details.link!.to))}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{details.link.label}</Text></Pressable> : null}
  </View>
}

function ValueRows({ rows, ink, dark }: { rows: NonNullable<CatalogRow['columns']>; ink: CatalogInk; dark: boolean }) {
  // A line with no part of its own keeps the dot's room, so the labels start together; the total closes the list at the edge.
  const marked = rows.some(row => row.light)
  return <View style={{ gap: 16 }}>{rows.map(row => <View key={row.label} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16,
    ...(row.total ? { borderTopWidth: 1, borderColor: ink.border, paddingTop: 16 } : {}) }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 }}>
      {row.light || row.dark ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dark ? row.dark : row.light, ...(row.outlined ? { borderWidth: 1, borderColor: ink.accent } : {}) }} /> : marked && !row.total ? <View style={{ width: 8 }} /> : null}
      <Text style={{ color: row.total ? ink.text : ink.secondary, fontSize: 14, lineHeight: 20, fontWeight: row.total ? '600' : undefined }}>{row.label}</Text>
    </View>
    <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '600' }}>{row.value}</Text>
  </View>)}</View>
}
