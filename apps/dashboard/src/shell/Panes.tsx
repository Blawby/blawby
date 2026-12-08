import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Image, Modal, Platform, Pressable, Text, View } from 'react-native'
import { paneModes, type DashboardLevel } from '../../../../shared/dashboard-route'
import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'
import { Dashboard } from '../Dashboard'
import type { CatalogHead, DashboardHost, ShellWorkspace } from '../host'
import { ArrowLeft, Search, X } from '../Glyphs'
import { icons } from '../icons'
import { fontStyle } from '../fonts'
import { LinkOrigin, useLink } from '../catalog/link'
import { data, type Breakpoints } from './breakpoints'
import { Backdrop } from '../Backdrop'
import { SurfaceInset } from '../SaveBar'

export type Ink = DashboardPresentation['light']
export type PaneLabels = Pick<ShellWorkspace['chrome'], 'back_label' | 'close_label' | 'search_label' | 'retry_label' | 'load_failure_label' | 'page_failure_label' | 'load_failure_image' | 'screen_names'>
type Head = CatalogHead & { /** Read before a change made elsewhere: not a head to open a row from. */ stale?: boolean }
type Mode = 'index' | 'pair' | 'yield'

/** A pane's widths when it stands alone: a single concern, a list read top to bottom, or a record's bounded summary. */
const COLUMN = { leaf: 576, reading: 768, record: 504 } as const
const hidden = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 } as const

/** A leaf is a sheet over its index below the pane width and a pane beside it from there; the outermost level is always the screen. */
/** A pane is one screen at one path: two products are two panes of the same name. */
const keyOf = (level: DashboardLevel) => level.id + ' ' + level.path
const isLeaf = (levels: readonly DashboardLevel[], at: number) => at > 0 && (levels[at]!.index === false || levels[at]!.index === 'when-open' && at === levels.length - 1)

/** A screen's primary action beside its large title: filled, its picture and its label. */
function Pill({ ink, label, testID, to, onPress, children }: { ink: Ink; label: string; testID?: string; to: string; onPress(): void; children: ReactNode }) {
  const link = useLink()
  return <Pressable accessibilityLabel={label} testID={testID} {...link(to, onPress)}
    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 12, borderRadius: 999, backgroundColor: ink.text }}>
    {children}<Text numberOfLines={1} style={{ color: ink.background, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 500) }}>{label}</Text></Pressable>
}

function Round({ ink, label, testID, to, onPress, children }: { ink: Ink; label: string; testID?: string; to?: string; onPress(): void; children: ReactNode }) {
  const link = useLink()
  return <Pressable accessibilityLabel={label} testID={testID} {...(to ? link(to, onPress) : { accessibilityRole: 'button' as const, onPress })}
    style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.card }}>{children}</Pressable>
}

interface PaneProps {
  level: DashboardLevel
  mode: Mode
  leaf: boolean
  /** Drawn as a sheet over its index. */
  sheet: boolean
  /** Stepped aside for the levels beside it: still mounted, so it reads again as the business changes and is current when the reader comes back. */
  away: boolean
  /** The first pane on screen carries Back; a pane beside it is reached from that one. */
  first: boolean
  last: boolean
  basis?: `${number}%`
  /** Where Back leads, and where dismissing this level leads. */
  up: string | null
  exit: string | null
  /** The level below this one was a leaf, so focus returns here when it closes. */
  held: boolean
  head?: Head
  bp: Breakpoints
  host: DashboardHost
  url: string
  ink: Ink
  labels?: PaneLabels
  colorScheme: 'light' | 'dark'
  initialDocument?: unknown
  /** `initialDocument` was held from an earlier read, not read for this page. */
  revalidate: boolean
  titled(id: string, head: Head): void
  changed(id: string): void
  openSearch(): void
}

/** One level of the chain: its header from the document it reads, and the screen itself. */
function Pane({ level, mode, leaf, sheet, away, first, last, basis, up, exit, held, head, bp, host, url, ink, labels, colorScheme, initialDocument, revalidate, titled, changed, openSearch }: PaneProps) {
  const [failure, setFailure] = useState('')
  // A pane opens on the document it had when it opened, for the path it was read for; its screen reads from there.
  const [seed] = useState(() => ({ path: level.documentPath, document: initialDocument, revalidate }))
  const seeded = seed.path === level.documentPath
  // A head drawn from a document read ahead may name a row that is no longer first: no row opens from it until the screen's own read answers.
  const heldHead = useRef(seeded && seed.revalidate)
  // The head kept from an earlier visit of this level is the earlier document's: no row opens from it until this pane's screen reports its own.
  const reported = useRef(false)
  const title = useRef<React.ComponentRef<typeof Text>>(null)
  const report = (cause: unknown) => setFailure(cause instanceof Error ? cause.message : String(cause))
  const current = useRef({ leaf, exit })
  current.current = { leaf, exit }
  const key = keyOf(level)
  const paneHost = useMemo<DashboardHost>(() => ({
    ...host,
    titled: screen => {
      reported.current = true
      const stale = heldHead.current
      heldHead.current = false
      titled(key, { ...screen, stale })
    },
    loaded: document => {
      reported.current = true
      const stale = heldHead.current
      heldHead.current = false
      titled(key, { title: document.screen.title, auto_open: document.screen.auto_open, owns_header: true, stale })
      host.loaded?.(document)
    },
    // A leaf that saved or was dismissed leaves for its index.
    closed: () => {
      if (current.current.leaf && current.current.exit) host.dismiss(current.current.exit).catch(report)
    },
    changed: () => { host.changed?.(); changed(key) },
  }), [host, key, titled, changed])

  const query = new URLSearchParams(url.split('?')[1] ?? '')
  // A level in a mode its URL names (its translations, its preview) is that mode's screen; a filtered or searched list is the reader's own choice.
  const chosen = query.has('editMode') || level.screen === 'layout' && (query.has('settings') || query.has('search'))
  const target = head && reported.current && !head.stale ? head.create_open ?? (bp.known && bp.lg && !chosen ? head.auto_open : undefined) : undefined
  const been = useRef(false)
  if (mode !== 'index') been.current = true
  // A record being made opens its first step at every width; beside an empty pane an index opens the row its document names. Back still leaves the index.
  useEffect(() => {
    if (!target || mode !== 'index' || query.has('editMode') || level.autoOpenOnce && been.current) return
    if (target.split('?')[0] === level.path) return
    host.openRoute({ to: target, presentation: 'page', replace: true }).catch(report)
  }, [target, mode])
  // Focus comes back to the level a sheet covered.
  const previous = useRef(mode)
  useEffect(() => {
    const before = previous.current
    previous.current = mode
    if (Platform.OS === 'web' && mode === 'index' && before !== 'index' && (held || !bp.lg)) (title.current as unknown as { focus?(): void } | null)?.focus?.()
  }, [mode])

  const ownsHeader = level.screen === 'today' || level.screen === 'layout' || head?.owns_header === true
  const fill = ownsHeader || level.screen === 'insights' || level.screen === 'agreement_sign' || level.screen === 'agreement_prepare'
  const column = level.column ?? (level.screen === 'catalog' && !leaf ? 'reading' : undefined)
  const record = column === 'record'
  const maxWidth = !column || leaf || mode === 'pair' && !record ? undefined : record ? COLUMN.record : bp.lg ? COLUMN[column] : undefined
  const gutter = bp.sm ? 24 : 16
  const backTo = head?.back_to ?? up
  const large = bp.lg ? 32 : 24
  const heading = { color: ink.text, ...fontStyle('Poppins', 600) }
  const action = head?.header_action
  const ActionIcon = action?.icon ? icons[action.icon as keyof typeof icons] : undefined
  // Beside a large title the screen's action is a filled pill with its label; in a compact header it is its round picture.
  const actions = (pill: boolean) => <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, minWidth: 40 }}>
    {head?.palette && labels ? <Round ink={ink} label={head.palette.title} testID="dashboard-search" onPress={openSearch}><Search size={20} color={ink.text} /></Round> : null}
    {action?.to && action.avatar && !bp.md ? <Round ink={ink} label={action.label} to={action.to} onPress={() => void host.openRoute({ to: action.to!, presentation: 'page' }).catch(report)}>
      {action.image ? <Image accessibilityIgnoresInvertColors source={{ uri: action.image }} style={{ width: action.image_size ?? 32, height: action.image_size ?? 32, borderRadius: (action.image_size ?? 32) / 2 }} />
        : <Text style={{ color: ink.text, fontWeight: '600' }}>{(action.summary ?? action.label).slice(0, 1).toUpperCase()}</Text>}
    </Round> : action?.to && !action.avatar && pill ? <Pill ink={ink} label={action.label} testID={`dashboard-action-${action.id}`} to={action.to} onPress={() => void host.openRoute({ to: action.to!, presentation: 'page' }).catch(report)}>
      {ActionIcon ? <ActionIcon size={20} color={ink.background} /> : null}</Pill>
      : action?.to && !action.avatar && ActionIcon ? <Round ink={ink} label={action.label} to={action.to} onPress={() => void host.openRoute({ to: action.to!, presentation: 'page' }).catch(report)}><ActionIcon size={20} color={ink.text} /></Round> : null}
  </View>
  const titleProps = { ref: title, role: 'heading' as const, 'aria-level': 1, tabIndex: -1 as const }
  const back = backTo && labels && (first || !bp.lg) ? <Round ink={ink} label={labels.back_label} testID="dashboard-navbar-back" to={backTo}
    onPress={() => void host.openRoute({ to: backTo, presentation: 'page' }).catch(report)}><ArrowLeft size={20} color={ink.text} /></Round> : null
  const header = ownsHeader ? <Text {...titleProps} style={hidden}>{head?.title ?? ''}</Text>
    : leaf ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: gutter, paddingTop: gutter, paddingBottom: 8 }}>
      {sheet && labels && exit ? <Round ink={ink} label={labels.close_label} testID="dashboard-navbar-close" to={exit} onPress={() => void host.dismiss(exit).catch(report)}><X size={20} color={ink.text} /></Round> : null}
      <Text {...titleProps} style={[heading, sheet ? { flex: 1, textAlign: 'center', fontSize: 16 } : { flex: 1, fontSize: 32, lineHeight: 40 }]}>{head?.title ?? ''}</Text>
      {sheet ? <View style={{ width: 40 }} /> : null}
    </View>
      // A pushed level centres its compact title between Back and its actions on one row; a record beside its parent starts the row with its title.
      : record || backTo && head?.back_style !== 'button' ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 12, paddingHorizontal: gutter, ...record && { borderBottomWidth: 1, borderBottomColor: ink.border } }}>
        {record ? null : <View style={{ minWidth: 40 }}>{back}</View>}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text {...titleProps} numberOfLines={1} style={[heading, { fontSize: record ? 20 : 16, textAlign: record ? 'left' : 'center' }]}>{head?.title ?? ''}</Text>
        </View>
        {actions(false)}
      </View>
        // A tab root opens on its large title with its actions on the same row.
        : <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 16, paddingHorizontal: gutter, paddingTop: gutter, paddingBottom: 8 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text {...titleProps} style={[heading, { fontSize: large, lineHeight: bp.lg ? 40 : 32 }]}>{head?.title ?? ''}</Text>
          </View>
          {actions(true)}
        </View>
  const padding = fill ? 0 : record ? 24 : gutter
  const inside = level.screen === 'catalog' && padding > 0
  const name = level.name === undefined ? undefined : labels?.screen_names[level.name]
  const unreadable = labels && { title: name ? labels.load_failure_label.replace('{name}', name) : labels.page_failure_label, image: labels.load_failure_image, retry_label: labels.retry_label }
  return <View nativeID={`dashboard-panel-${level.id}`} {...data({ shellPane: mode })} style={[{ minWidth: 0, minHeight: 0, backgroundColor: ink.background },
    sheet ? { flex: 1 } : basis ? { flexBasis: basis, flexGrow: 0, flexShrink: 0 } : { flex: 1 }, !sheet && !last && { borderRightWidth: 1, borderRightColor: ink.border }, away && { display: 'none' }]}>
    {away ? null : header}
    {/* A catalog draws the pane's side and bottom padding inside its own scroll (SurfaceInset), so its form footer spans the pane. */}
    <View style={{ flex: 1, minHeight: 0, ...inside ? { paddingTop: padding } : { padding } }}>
      <View style={[{ flex: 1, minHeight: 0, width: '100%' }, maxWidth ? { maxWidth, ...record && { alignSelf: 'center' as const } } : null]}>
        {leaf && head?.lead ? <Text style={{ color: ink.secondary, fontSize: 16, lineHeight: 24, marginBottom: 32, paddingHorizontal: inside ? padding : 0, ...fontStyle('Poppins', 400) }}>{head.lead}</Text> : null}
        {failure ? <Text accessibilityRole="alert" style={{ color: ink.accent, paddingBottom: 12, paddingHorizontal: inside ? padding : 0 }}>{failure}</Text> : null}
        <SurfaceInset.Provider value={inside ? padding : 0}><Dashboard screen={level.screen} documentPath={level.documentPath} host={paneHost} route={url} colorScheme={colorScheme} initialDocument={seeded ? seed.document : undefined} revalidate={seeded && seed.revalidate} unreadable={unreadable} /></SurfaceInset.Provider>
        {/* The guest page of what this level edits, over the whole screen while the URL names it. */}
        {level.preview && query.get('editMode') === 'preview' ? <View style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
          <Dashboard screen="preview" documentPath={level.documentPath} host={paneHost} route={url} colorScheme={colorScheme} />
        </View> : null}
      </View>
    </View>
  </View>
}

/** A form over the page that opened it: every pane reads again once it closes. */
function FormOverlay({ level, host, url, colorScheme, changed }: { level: DashboardLevel; host: DashboardHost; url: string; colorScheme: 'light' | 'dark'; changed(id: string): void }) {
  const form = useMemo<DashboardHost>(() => ({ ...host, closed: () => { host.changed?.(); changed(keyOf(level)) } }), [host, level.id, level.path, changed])
  return <View style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
    <Dashboard screen="form" documentPath={level.documentPath} route={url} colorScheme={colorScheme} host={form} />
  </View>
}

/**
 * The levels of a dashboard URL as panes: an index is the whole screen with nothing open, the left column once a child is, and it steps aside when a
 * grandchild owns both columns. Below the pane width a pair is one screen at a time, and a leaf is a sheet over its index.
 */
export function Panes({ host, url, levels: every, bp, ink, labels, colorScheme, initialDocuments, held, covered, menuTo, openSearch }: {
  host: DashboardHost
  url: string
  levels: readonly DashboardLevel[]
  bp: Breakpoints
  ink: Ink
  labels?: PaneLabels
  colorScheme: 'light' | 'dark'
  initialDocuments?: Readonly<Record<string, unknown>>
  /** A document the shell already read for a path, drawn while the pane reads it again. */
  held(path: string): unknown
  covered?: boolean
  /** The Menu a destination root exits to. */
  menuTo?: string
  openSearch(): void
}) {
  const [heads, setHeads] = useState<Record<string, Head>>({})
  const titled = useCallback((id: string, head: Head) => setHeads(all => ({ ...all, [id]: head })), [])
  // Every other pane's head was read before this change; it is not one to open a row from until it has read again.
  const changed = useCallback((id: string) => setHeads(all => Object.fromEntries(Object.entries(all).map(([key, head]) => [key, key === id ? head : { ...head, stale: true }]))), [])
  // A form is drawn over the page that opened it and is no pane of its own.
  const levels = useMemo(() => every.filter(level => level.screen !== 'form'), [every])
  const forms = every.filter(level => level.screen === 'form')
  const modes = paneModes(levels, bp.wide)
  const search = url.includes('?') ? url.slice(url.indexOf('?')) : ''
  // Back is the level's declared exit (the Menu, or a path under its scope) or the level above it; the query rides along, so a calendar is left for the same calendar.
  function upOf(at: number): string | null {
    const level = levels[at]!
    const scope = level.path.split('/').slice(0, 3).join('/')
    const path = level.back === 'menu' ? menuTo ?? null : level.back !== undefined ? (level.back ? `${scope}/${level.back}` : scope) : levels[at - 1]?.path ?? null
    return path === null ? null : path + search
  }
  // Dismissing a step of a record being made leaves the making, for where its index's own Back goes.
  const exitOf = (at: number) => at > 0 && heads[keyOf(levels[at - 1]!)]?.create_open ? upOf(at - 1) ?? upOf(at) : upOf(at)
  const end = levels.length - 1
  const lastLeaf = end >= 0 && isLeaf(levels, end)
  // Three panes share the width; a pair halves it.
  const third = bp.wide && levels[end]?.thirdPane === true
  function pane(at: number, sheet: boolean, first: boolean, last: boolean, away = false) {
    const level = levels[at]!
    const below = end - at
    const served = initialDocuments?.[level.documentPath]
    const earlier = served === undefined ? held(level.documentPath) : undefined
    return <Pane key={keyOf(level)} level={level} mode={modes[at]!} leaf={isLeaf(levels, at)} sheet={sheet} away={away} first={first} last={last}
      basis={sheet || last ? undefined : third && below === 2 ? '24.3%' : third && below === 1 ? '51.4%' : '50%'} up={upOf(at)} exit={exitOf(at)}
      held={at < end && isLeaf(levels, at + 1)} head={heads[keyOf(level)]} bp={bp} host={host} url={url} ink={ink} labels={labels} colorScheme={colorScheme}
      initialDocument={served ?? earlier} revalidate={earlier !== undefined} titled={titled} changed={changed} openSearch={openSearch} />
  }
  const [failure, setFailure] = useState('')
  const leave = (to: string | null) => { if (to) host.dismiss(to).catch((cause: unknown) => setFailure(cause instanceof Error ? cause.message : String(cause))) }
  const overlays = <>
    {failure ? <Text accessibilityRole="alert" style={{ position: 'absolute', top: 0, left: 0, right: 0, padding: 12, color: ink.accent, backgroundColor: ink.background }}>{failure}</Text> : null}
    {forms.map(level => <FormOverlay key={keyOf(level)} level={level} host={host} url={url} colorScheme={colorScheme} changed={changed} />)}
  </>
  // The panes are one keyed list at every width, so a change of width keeps each screen and what it holds; a level not drawn in place stays in it, hidden.
  const base = lastLeaf ? (modes[end - 1] === 'yield' ? -1 : end - 1) : end
  const inline = bp.lg ? levels.map((_, at) => at).filter(at => modes[at] !== 'yield') : base >= 0 ? [base] : []
  const sheetLevel = !bp.lg && lastLeaf ? end : -1
  const exit = lastLeaf ? exitOf(end) : null
  return <LinkOrigin.Provider value={host.apiBaseUrl}><View style={{ flex: 1, minHeight: 0, flexDirection: bp.lg ? 'row' : 'column' }}>
    {levels.map((_, at) => at === sheetLevel ? null : pane(at, false, at === inline[0], at === inline[inline.length - 1], !inline.includes(at)))}
    {!bp.lg && lastLeaf ? <Modal visible={!covered} transparent animationType="slide" presentationStyle="overFullScreen" onRequestClose={() => leave(exit)}>
      <LinkOrigin.Provider value={host.apiBaseUrl}>
        <Backdrop onPress={() => leave(exit)} color="rgba(0,0,0,0.4)" />
        {/* The sheet takes focus when it opens, as a dialog's content does, so no control inside it is drawn focused. */}
        <View accessibilityViewIsModal tabIndex={-1} {...data({ shell: 'sheet' })} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: 96, borderTopLeftRadius: 16, borderTopRightRadius: 16, overflow: 'hidden', backgroundColor: ink.background, outlineStyle: 'solid', outlineWidth: 0 }}>
          <View style={{ alignSelf: 'center', width: 48, height: 6, borderRadius: 3, marginTop: 16, backgroundColor: ink.border }} />
          {pane(end, true, true, true)}
        </View>
      </LinkOrigin.Provider>
    </Modal> : null}
    {overlays}
  </View></LinkOrigin.Provider>
}
