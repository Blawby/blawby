import type { createDocuments } from './documents'
import { writeDocuments } from '../../../../shared/dashboard-document-change'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { readRefused, useMessage } from '../catalog/ink'
import { Image, Platform, Pressable, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Modal, dialogOpen } from '../Dialog'
import { dashboardAutoOpens, isLeafLevel, resolveDashboardRoute, shownLevels, type DashboardLevel } from '../../../../shared/dashboard-route'
import { dashboardPaneSplit, type DashboardPresentation } from '../../../../shared/dashboard-presentation'
import { Dashboard } from '../Dashboard'
import type { CatalogHead, DashboardHost, ShellWorkspace } from '../host'
import type { CatalogRow } from '../../../../shared/catalog-screen'
import { ArrowLeft, Languages, Search, X } from '../Glyphs'
import { Picture } from '../Picture'
import { fontStyle } from '../fonts'
import { LinkOrigin, useLink } from '../catalog/link'
import { MenuPopover } from '../MenuPopover'
import { data, type Breakpoints } from './breakpoints'
import { Backdrop } from '../Backdrop'
import { FailureCard } from '../FailureCard'
import { SurfaceBack, SurfaceFit, SurfaceInset } from '../SaveBar'
import { Button } from '../agreement/ui'
import { dashboardTabTitle } from '../../../../shared/dashboard-first-paint'

export type Ink = DashboardPresentation['light']
export type PaneLabels = Pick<ShellWorkspace['chrome'], 'back_label' | 'close_label' | 'search_label' | 'retry_label' | 'load_failure_label' | 'page_failure_label' | 'load_failure_image' | 'screen_names'>
type Head = CatalogHead & { documentPath: string; generation: number; /** Read before a change made elsewhere: not a head to open a row from. */ stale?: boolean }
type Mode = 'index' | 'pair' | 'yield'

/**
 * A screen that failed to draw, in its own pane: the pane's header and the workspace's tabs stay, and the failure says so with Try again and a way back.
 * A read the server refused goes on to the route, whose screen for its status (sign-in, a business that can't be opened, not found) replaces the
 * workspace; so does a failure without the workspace's words to say it in.
 */
class ScreenBoundary extends React.Component<{ children: ReactNode; failed(cause: unknown): void; fallback(retry: () => void): ReactNode | null }, { cause?: { error: unknown } }> {
  state: { cause?: { error: unknown } } = {}
  static getDerivedStateFromError(error: unknown) { return { cause: { error } } }
  // A refused read was reported where it was read.
  componentDidCatch(error: unknown) { if (!readRefused(error)) this.props.failed(error) }
  render() {
    if (!this.state.cause) return this.props.children
    if (readRefused(this.state.cause.error)) throw this.state.cause.error
    const shown = this.props.fallback(() => this.setState({ cause: undefined }))
    if (shown === null) throw this.state.cause.error
    return shown
  }
}

/** A pane's widths when it stands alone: a single concern, a list read top to bottom, or a record's bounded summary. */
const COLUMN = { leaf: 576, reading: 768, record: 504 } as const
/** A panel beside the screen that opened it, as Airbnb's selected nights beside its calendar. */
const ASIDE = 384
const hidden = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 } as const

/** A pane is one screen at one path: two products are two panes of the same name. */
const keyOf = (level: DashboardLevel) => level.id + ' ' + level.path

/** A screen's primary action beside its large title: filled, its picture and its label. */
function Pill({ ink, label, testID, to, disabled, onPress, children }: { ink: Ink; label: string; testID?: string; to: string; disabled?: boolean; onPress(): void; children: ReactNode }) {
  const link = useLink()
  return <Pressable accessibilityLabel={label} testID={testID} disabled={disabled} aria-disabled={disabled} {...(disabled ? { role: 'button' as const } : link(to, onPress))}
    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 12, borderRadius: 999, backgroundColor: disabled ? ink.disabled_fill : ink.text }}>
    {children}<Text numberOfLines={1} style={{ color: disabled ? ink.disabled : ink.background, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 500) }}>{label}</Text></Pressable>
}

function Round({ ink, label, testID, to, disabled, expanded, onPress, children }: { ink: Ink; label: string; testID?: string; to?: string; disabled?: boolean; expanded?: boolean; onPress(): void; children: ReactNode }) {
  const link = useLink()
  return <Pressable accessibilityLabel={label} testID={testID} disabled={disabled} aria-disabled={disabled} {...(to && !disabled ? link(to, onPress) : { accessibilityRole: 'button' as const, onPress })}
    {...(expanded === undefined ? {} : { 'aria-expanded': expanded, 'aria-haspopup': 'menu' as const })}
    style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.card }}>{children}</Pressable>
}

/** An action with no picture in a compact header: its label, as Vue's All photos. */
function Label({ ink, label, testID, to, disabled, onPress }: { ink: Ink; label: string; testID?: string; to: string; disabled?: boolean; onPress(): void }) {
  const link = useLink()
  return <Pressable accessibilityLabel={label} testID={testID} disabled={disabled} {...(disabled ? { role: 'button' as const } : link(to, onPress))}
    style={({ hovered }: { hovered?: boolean }) => ({ height: 40, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 999, backgroundColor: hovered ? ink.muted : ink.card })}>
    <Text numberOfLines={1} style={{ color: disabled ? ink.disabled : ink.text, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 500) }}>{label}</Text></Pressable>
}

/** An action that opens its choices below it, as Vue's + offers adding photos or a room. */
function ActionMenu({ ink, action, open, children }: { ink: Ink; action: CatalogRow; open(to: string): void; children: ReactNode }) {
  const [shown, setShown] = useState(false)
  return <View style={{ zIndex: 2 }}>
    <Round ink={ink} label={action.label} testID={`dashboard-action-${action.id}`} expanded={shown} onPress={() => setShown(!shown)}>{children}</Round>
    {shown ? <MenuPopover ink={ink} choices={action.menu!} testID={`dashboard-action-${action.id}`} top={44} choose={choice => { setShown(false); if (choice.to) open(choice.to) }} /> : null}
  </View>
}

interface PaneProps {
  level: DashboardLevel
  /** The level above this one was on screen before this address: the row was opened from its list. */
  fromList: boolean
  mode: Mode
  leaf: boolean
  /** Drawn as a sheet over its index. */
  sheet: boolean
  /** Drawn at a fixed width beside the screen that opened it, which keeps the rest of the frame. */
  aside: boolean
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
  /** Opened beside an editor's list, so it fills its side of the pair as Vue's editor panes do. */
  besideEditor: boolean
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
  arrivingDocument(path: string): Promise<unknown> | undefined
  titled(id: string, head: Head): void
  parents: readonly DashboardLevel[]
  store: ReturnType<typeof createDocuments>
  /** Who to tell when the panel beside a screen saves: the screens beside it. */
  beside: Set<() => void>
  openSearch(): void
}

/** One level of the chain: its header from the document it reads, and the screen itself. */
function Pane({ level, fromList, mode, leaf, sheet, aside, away, first, last, basis, up, exit, held, besideEditor, head, bp, host, url, ink, labels, colorScheme, initialDocument, revalidate, arrivingDocument, titled, parents, store, beside, openSearch }: PaneProps) {
  const say = useMessage()
  const [failure, setFailure] = useState('')
  const [formCommit, setFormCommit] = useState<Parameters<NonNullable<DashboardHost['formCommit']>>[0]>()
  // A pane opens on the document it had when it opened, for the path it was read for; its screen reads from there.
  const [seed] = useState(() => ({ path: level.documentPath, document: initialDocument, revalidate, generation: store.generation(level.documentPath) }))
  // A first-paint seed expires when the host stops supplying it. A held document is always revalidated.
  const seeded = seed.path === level.documentPath && seed.generation === store.generation(level.documentPath) && (seed.revalidate || seed.document === initialDocument)
  // A head drawn from a document read ahead may name a row that is no longer first: no row opens from it until the screen's own read answers.
  const heldHead = useRef(seeded && seed.revalidate)
  // The head kept from an earlier visit of this level is the earlier document's: no row opens from it until this pane's screen reports its own.
  const reported = useRef(false)
  const title = useRef<React.ComponentRef<typeof Text>>(null)
  const report = (cause: unknown) => setFailure(say(cause))
  const current = useRef({ leaf, exit })
  current.current = { leaf, exit }
  const writer = useRef(Symbol()).current
  const scope = useRef({ level, parents })
  scope.current = { level, parents }
  const key = keyOf(level)
  const documentPath = level.documentPath
  const arrivalRead = useRef(level.thirdPane && level.org !== null ? level.documentPath : undefined)
  const paneHost = useMemo<DashboardHost>(() => ({
    ...host,
    formCommit: setFormCommit,
    request: (path, method, body, signal) => {
      if (path === arrivalRead.current && (method === undefined || method === 'GET') && !signal) {
        arrivalRead.current = undefined
        return arrivingDocument(path) ?? store.read(path, signal)
      }
      return path === documentPath && (!method || method === 'GET') ? store.read(path, signal) : host.request(path, method, body, signal)
    },
    titled: screen => {
      reported.current = true
      const stale = heldHead.current
      heldHead.current = false
      titled(key, { ...screen, documentPath, generation: store.generation(documentPath), stale })
    },
    loaded: document => {
      reported.current = true
      const stale = heldHead.current
      heldHead.current = false
      titled(key, { title: document.screen.title, auto_open: document.screen.auto_open, owns_header: true, documentPath, generation: store.generation(documentPath), stale })
      host.loaded?.(document)
    },
    // A leaf that saved or was dismissed leaves for its index.
    closed: () => {
      if (current.current.leaf && current.current.exit) host.dismiss(current.current.exit).catch(report)
    },
    changed: extra => {
      host.changed?.({ ...writeDocuments(scope.current.level, scope.current.parents, host.organizationId, extra), writer })
      if (level.aside) for (const listener of beside) listener()
    },
    subscribeRefresh: listener => {
      const stop = host.subscribeRefresh(listener)
      const local = store.subscribe(writer, documentPath, () => listener('document'))
      return () => { stop(); local() }
    },
    subscribeBeside: listener => { beside.add(listener); return () => { beside.delete(listener) } },
  }), [host, key, documentPath, titled, beside, level.aside, arrivingDocument, store, writer])

  const query = new URLSearchParams(url.split('?')[1] ?? '')
  // A third pane opens by itself where three fit, or when its row was not opened from the list beside it (a booking followed from Calendar).
  // Below three, a row opened from its list keeps the list beside it, so the third pane waits to be asked for.
  const opensBeside = (to: string) => bp.wide || !fromList || resolveDashboardRoute(to)?.thirdPane !== true
  const target = head && reported.current && !head.stale ? head.create_open ?? (bp.known && bp.lg && dashboardAutoOpens(level, url) && head.auto_open && opensBeside(head.auto_open) ? head.auto_open : undefined) : undefined
  const been = useRef(false)
  if (mode !== 'index') been.current = true
  // A record being made opens its first step at every width; beside an empty pane an index opens the row its document names. Back still leaves the index.
  useEffect(() => {
    if (!target || mode !== 'index' || query.has('editMode') || level.autoOpenOnce && been.current) return
    if (target.split('?')[0] === level.path) return
    host.openRoute({ to: target, presentation: 'page', replace: true }).catch(report)
  }, [target, mode])
  // A panel takes focus as it opens, so the keyboard is in it, and Escape closes it.
  useEffect(() => { if (Platform.OS === 'web' && aside) (title.current as unknown as { focus?(): void } | null)?.focus?.() }, [aside])
  const escape = aside && exit && Platform.OS === 'web' ? { onKeyDown: (event: { nativeEvent: { key: string } }) => { if (event.nativeEvent.key === 'Escape' && !dialogOpen()) host.dismiss(exit).catch(report) } } : {}
  // Focus comes back to the level a sheet covered.
  const previous = useRef(mode)
  useEffect(() => {
    const before = previous.current
    previous.current = mode
    if (Platform.OS === 'web' && mode === 'index' && before !== 'index' && (held || !bp.lg)) (title.current as unknown as { focus?(): void } | null)?.focus?.()
  }, [mode])

  const ownsHeader = level.screen === 'today' || level.screen === 'layout' || head?.owns_header === true
  const fill = ownsHeader || level.screen === 'insights' || level.screen === 'agreement_sign' || level.screen === 'agreement_prepare'
  const column = besideEditor ? undefined : level.column ?? (level.screen === 'catalog' && !leaf ? 'reading' : undefined)
  const record = column === 'record'
  const maxWidth = !column || column === 'frame' || leaf || mode === 'pair' && !record ? undefined : record ? COLUMN.record : bp.lg ? COLUMN[column] : undefined
  const gutter = bp.sm ? 24 : 16
  const backTo = head?.back_to ?? up
  const large = bp.lg ? 32 : 24
  const heading = { color: ink.text, ...fontStyle('Poppins', 600) }
  const open = (to: string) => void host.openRoute({ to, presentation: 'page' }).catch(report)
  // An action whose destination is already open beside it, as Add availability while its form is, is drawn off; one that changes this level's own state, as Manage photos, is not.
  const here = url.split('?')[0]
  const opened = (to?: string) => Boolean(to) && to!.split('?')[0] === here && to!.split('?')[0] !== level.path
  // Translate opens this level's own translations: a deeper level open beside it is closed, so only this level's sheet opens.
  const translateTo = head?.translate ? (() => { const [path, query] = url.split('?') as [string, string | undefined]; const next = new URLSearchParams(path === level.path ? query : ''); next.delete('locale'); next.set('editMode', 'translations'); return `${level.path}?${next}` })() : undefined
  const translate = translateTo ? <Round ink={ink} label={head!.translate!} testID="dashboard-translate" to={translateTo} onPress={() => open(translateTo)}><Languages size={20} color={ink.text} /></Round> : null
  // Beside a large title an action is a filled pill with its label; in a compact header it is its round picture, or its label where it has none.
  const actions = (pill: boolean) => <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, minWidth: 40 }}>
    {head?.palette && labels ? <Round ink={ink} label={head.palette.title} testID="dashboard-search" onPress={openSearch}><Search size={20} color={ink.text} /></Round> : null}
    {translate}
    {(head?.header_actions ?? []).map(action => {
      const off = opened(action.to)
      if (action.menu) return <ActionMenu key={action.id} ink={ink} action={action} open={open}>{action.icon ? <Picture name={action.icon} size={20} color={ink.text} /> : null}</ActionMenu>
      if (!action.to) return null
      if (action.avatar) return bp.md ? null : <Round key={action.id} ink={ink} label={action.label} to={action.to} onPress={() => open(action.to!)}>
        {action.image ? <Image accessibilityIgnoresInvertColors source={{ uri: action.image }} style={{ width: action.image_size ?? 32, height: action.image_size ?? 32, borderRadius: (action.image_size ?? 32) / 2 }} />
          : <Text style={{ color: ink.text, fontWeight: '600' }}>{(action.summary ?? action.label).slice(0, 1).toUpperCase()}</Text>}</Round>
      if (pill) return <Pill key={action.id} ink={ink} label={action.label} testID={`dashboard-action-${action.id}`} to={action.to} disabled={off} onPress={() => open(action.to!)}>
        {action.icon ? <Picture name={action.icon} size={20} color={off ? ink.disabled : ink.background} /> : null}</Pill>
      if (action.icon) return <Round key={action.id} ink={ink} label={action.label} testID={`dashboard-action-${action.id}`} to={action.to} disabled={off} onPress={() => open(action.to!)}><Picture name={action.icon} size={20} color={off ? ink.disabled : ink.text} /></Round>
      return <Label key={action.id} ink={ink} label={action.label} testID={`dashboard-action-${action.id}`} to={action.to} disabled={off} onPress={() => open(action.to!)} />
    })}
    {formCommit ? <Button testID="catalog-save" ink={ink} primary label={formCommit.label} disabled={formCommit.disabled} busy={formCommit.busy} onPress={formCommit.run} /> : null}
  </View>
  const titleProps = { ref: title, role: 'heading' as const, 'aria-level': 1, tabIndex: -1 as const }
  const backControl = (to: string) => labels ? <Round ink={ink} label={labels.back_label} testID="dashboard-navbar-back" to={to}
    onPress={() => void host.openRoute({ to, presentation: 'page' }).catch(report)}><ArrowLeft size={20} color={ink.text} /></Round> : null
  const back = backTo && (first || !bp.lg) ? backControl(backTo) : null
  // A large title stands over its capped column, not against the pane's edge. The column's own gutter is inside it for a catalog and outside it otherwise.
  const columnTitle = maxWidth ? { width: '100%' as const, maxWidth: level.screen === 'catalog' ? maxWidth : maxWidth + 2 * gutter, alignSelf: 'center' as const } : null
  const close = (sheet || aside) && labels && exit ? <Round ink={ink} label={labels.close_label} testID="dashboard-navbar-close" to={exit} onPress={() => void host.dismiss(exit).catch(report)}><X size={20} color={ink.text} /></Round> : null
  // A sheet or panel one step into what it opened goes back to that step; Close still leaves it.
  // Its own Back at every width: beside the screen that opened it a panel is not the first pane, and still steps back to the step before.
  const stepBack = close && head?.back_to && head.back_to.split('?')[0] !== exit!.split('?')[0] ? backControl(head.back_to) : null
  const header = head?.step_heading ? null : ownsHeader ? <Text {...titleProps} aria-hidden style={hidden}>{head?.title ?? ''}</Text>
    : leaf ? <View style={[{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: gutter, ...(head?.compact_sheet
      ? { gap: 8, paddingTop: 4, paddingBottom: 4 } : { gap: 12, paddingTop: gutter, paddingBottom: 8 }) }, columnTitle]}>
      {stepBack ?? close}
      <Text {...titleProps} style={[heading, { flex: 1, textAlign: 'center', fontSize: 16 }]}>{head?.title ?? ''}</Text>
      {head?.compact_sheet && head.date_chip ? <View style={{ maxWidth: '38%', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: ink.muted }}>
        <Text style={{ color: ink.text, fontSize: 13 }}>{head.date_chip}</Text>
      </View> : translate ?? (stepBack ? close : close ? <View style={{ width: 40 }} /> : null)}
    </View>
      // A pushed level centres its compact title between Back and its actions on one row; a record beside its parent starts the row with its title. A header stacks over
      // the content under it, so an action's menu opens over the page.
      : record || backTo && head?.back_style !== 'button' ? <View style={{ zIndex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 12, paddingHorizontal: gutter, ...record && { borderBottomWidth: 1, borderBottomColor: ink.border } }}>
        {record ? null : <View style={{ minWidth: 40 }}>{back}</View>}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text {...titleProps} numberOfLines={1} style={[heading, { fontSize: record ? 20 : 16, textAlign: record ? 'left' : 'center' }]}>{head?.title ?? ''}</Text>
        </View>
        {actions(false)}
        {/* A record closes back to the list it was opened from, as Vue's record panes did. */}
        {record && backTo && labels ? <Round ink={ink} label={labels.close_label} testID="dashboard-record-close" to={backTo}
          onPress={() => void host.openRoute({ to: backTo, presentation: 'page' }).catch(report)}><X size={20} color={ink.text} /></Round> : null}
      </View>
        // A tab root opens on its large title with its actions on the same row.
        : <View style={[{ zIndex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 16, paddingHorizontal: gutter, paddingTop: gutter, paddingBottom: 8 }, columnTitle]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text {...titleProps} style={[heading, { fontSize: large, lineHeight: bp.lg ? 40 : 32 }]}>{head?.title ?? ''}</Text>
          </View>
          {actions(true)}
        </View>
  const padding = fill ? 0 : record ? 24 : gutter
  // A sheet as tall as its content: each layer takes the height of what it holds instead of filling the sheet.
  const fitted = sheet && Boolean(head?.fit_sheet)
  const inside = level.screen === 'catalog' && padding > 0
  const name = level.name === undefined ? undefined : labels?.screen_names[level.name]
  const unreadable = labels && { title: name ? labels.load_failure_label.replace('{name}', name) : labels.page_failure_label, image: labels.load_failure_image, retry_label: labels.retry_label }
  // The way out of a screen that failed to draw: the step it came from, else the business's Today.
  const way = backTo ?? exit ?? (level.org ? `/dashboard/${encodeURIComponent(level.org)}` : '/dashboard')
  const screenFailure = (retry: () => void) => labels && unreadable ? <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
    <FailureCard testID="dashboard-screen-failure" origin={host.apiBaseUrl} ink={ink} failure={{ ...unreadable, message: unreadable.title, retry,
      back: { label: labels.back_label, go: () => void host.dismiss(way).catch(report) } }} />
  </View> : null
  return <View nativeID={`dashboard-panel-${level.id}`} {...data({ shellPane: mode })} {...escape} {...aside && { role: 'complementary' as const, 'aria-label': head?.title }} style={[{ minWidth: 0, minHeight: 0, backgroundColor: ink.background },
    sheet ? fitted ? { flexShrink: 1 } : { flex: 1 } : aside ? { width: ASIDE, flexGrow: 0, flexShrink: 0 } : basis ? { flexBasis: basis, flexGrow: 0, flexShrink: 0 } : { flex: 1 }, !sheet && !last && { borderRightWidth: 1, borderRightColor: ink.border }, away && { display: 'none' }]}>
    {away ? null : header}
    {/* A catalog draws the pane's side and bottom padding inside its own scroll (SurfaceInset), so its form footer spans the pane. */}
    <View style={{ ...fitted ? { flexShrink: 1 } : { flex: 1 }, minHeight: 0, ...inside ? { paddingTop: head?.compact_sheet ? 4 : padding } : { padding } }}>
      {/* A capped column sits in the middle of its pane, under its centred title, as Airbnb's account pages do. */}
      <View style={[{ ...fitted ? { flexShrink: 1 } : { flex: 1 }, minHeight: 0, width: '100%' }, maxWidth ? { maxWidth, alignSelf: 'center' as const } : null]}>
        {/* The level's one muted sentence under its header, as Vue's photo tour says how it is managed, 32 px above the content. */}
        {!ownsHeader && head?.lead ? <Text style={{ color: ink.secondary, fontSize: head.compact_sheet ? 13 : 16, lineHeight: head.compact_sheet ? 18 : 24, marginBottom: head.compact_sheet ? 8 : 32, paddingHorizontal: inside ? padding : 0, ...fontStyle('Poppins', 400) }}>{head.lead}</Text> : null}
        {failure ? <Text accessibilityRole="alert" style={{ color: ink.accent, paddingBottom: 12, paddingHorizontal: inside ? padding : 0 }}>{failure}</Text> : null}
        <ScreenBoundary failed={cause => void host.reportError(cause, 'Dashboard screen')} fallback={screenFailure}>
          <SurfaceBack.Provider value={close ?? back}><SurfaceInset.Provider value={inside ? padding : 0}><SurfaceFit.Provider value={fitted}><Dashboard screen={level.screen} documentPath={level.documentPath} host={paneHost} route={url} colorScheme={colorScheme} initialDocument={seeded ? seed.document : undefined} served={seeded && !seed.revalidate} revalidate={seeded && seed.revalidate} unreadable={unreadable} /></SurfaceFit.Provider></SurfaceInset.Provider></SurfaceBack.Provider>
        </ScreenBoundary>
        {/* The guest page of what this level edits, over the whole screen while the URL names it. */}
        {level.preview && query.get('editMode') === 'preview' ? <View style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
          <Dashboard screen="preview" documentPath={level.documentPath} host={paneHost} route={url} colorScheme={colorScheme} initialDocument={seeded ? seed.document : undefined} served={seeded && !seed.revalidate} revalidate={seed.revalidate} unreadable={unreadable} />
        </View> : null}
      </View>
    </View>
  </View>
}

function FormOverlay({ level, host, url, colorScheme, parents, titled, store }: { level: DashboardLevel; host: DashboardHost; url: string; colorScheme: 'light' | 'dark'; parents: readonly DashboardLevel[]; titled(id: string, head: Head): void; store: ReturnType<typeof createDocuments> }) {
  const { documentPath } = level
  const key = keyOf(level)
  const writer = useRef(Symbol()).current
  const form = useMemo<DashboardHost>(() => ({ ...host,
    request: (path, method, body, signal) => path === documentPath && (!method || method === 'GET')
      ? store.read(path, signal) : host.request(path, method, body, signal),
    titled: screen => titled(key, { ...screen, documentPath, generation: store.generation(documentPath) }),
    changed: extra => host.changed?.({ ...writeDocuments(level, parents, host.organizationId, extra), writer }),
    subscribeRefresh: listener => {
      const stop = host.subscribeRefresh(listener)
      const local = store.subscribe(writer, documentPath, () => listener('document'))
      return () => { stop(); local() }
    },
  }), [host, level, parents, key, documentPath, store, titled, writer])
  return <View style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
    <Dashboard screen="form" documentPath={level.documentPath} route={url} colorScheme={colorScheme} host={form} />
  </View>
}

/**
 * The levels of a dashboard URL as panes: an index is the whole screen with nothing open, the left column once a child is, and it steps aside when a
 * grandchild owns both columns. Below the pane width a pair is one screen at a time, and a leaf is a sheet over its index.
 */
/** The levels the last drawn address showed, across every shell this app has mounted. */
let lastShown: readonly string[] = []

export function Panes({ host, url, levels: every, bp, ink, labels, colorScheme, initialDocuments, store, arrivingDocument, covered, menuTo, organizationName, openSearch }: {
  host: DashboardHost
  url: string
  levels: readonly DashboardLevel[]
  bp: Breakpoints
  ink: Ink
  labels?: PaneLabels
  colorScheme: 'light' | 'dark'
  initialDocuments?: Readonly<Record<string, unknown>>
  /** A document the shell already read for a path, drawn while the pane reads it again. */
  store: ReturnType<typeof createDocuments>
  arrivingDocument(path: string): Promise<unknown> | undefined
  covered?: boolean
  /** The Menu a destination root exits to. */
  menuTo?: string
  organizationName?: string
  openSearch(): void
}) {
  const say = useMessage()
  const [heads, setHeads] = useState<Record<string, Head>>({})
  const titled = useCallback((id: string, head: Head) => setHeads(all => ({ ...all, [id]: head })), [])
  useLayoutEffect(() => {
    const paths = new Map(every.map(level => [keyOf(level), level.documentPath]))
    setHeads(all => {
      const open = Object.entries(all).filter(([id, head]) => paths.get(id) === head.documentPath)
      return open.length === Object.keys(all).length ? all : Object.fromEntries(open)
    })
  }, [every])
  const [beside] = useState(() => new Set<() => void>())
  // A form is drawn over the page that opened it and is no pane of its own.
  const levels = useMemo(() => every.filter(level => level.screen !== 'form'), [every])
  const forms = every.filter(level => level.screen === 'form')
  const { modes, inline, sheet: sheetLevel } = shownLevels(levels, bp.lg, bp.wide)
  const search = url.includes('?') ? url.slice(url.indexOf('?')) : ''
  // The levels on screen at the previous address, kept per address so a pane's later renders still know where its row was opened from. The
  // record is the module's, not this shell's: the apps push a new shell for each screen, and the screen under it is where the row was chosen.
  // Only the shell on top writes it, so a covered screen drawing again (its focus changing) cannot overwrite where the reader is.
  const arrival = useRef<{ url: string; from: readonly string[] }>(undefined)
  if (arrival.current?.url !== url) arrival.current = { url, from: lastShown }
  if (!covered) lastShown = levels.map(level => level.path)
  // Back is the level's declared exit (the Menu, or a path under its scope) or the level above it; the query rides along, so a calendar is left for the same calendar.
  function upOf(at: number): string | null {
    const level = levels[at]!
    const scope = level.path.split('/').slice(0, 3).join('/')
    const path = level.back === 'menu' ? menuTo ?? null : level.back !== undefined ? (level.back ? `${scope}/${level.back}` : scope) : levels[at - 1]?.path ?? null
    if (path === null) return null
    // A panel's own query stays with it: the screen beside it is left as it was.
    const kept = new URLSearchParams(search)
    for (const key of level.aside ?? []) kept.delete(key)
    return path + (kept.size ? `?${kept}` : '')
  }
  // Dismissing a step of a record being made leaves the making, for where its index's own Back goes.
  const headFor = (level: DashboardLevel) => {
    const head = heads[keyOf(level)]
    return head?.documentPath === level.documentPath && head.generation === store.generation(level.documentPath) ? head : undefined
  }
  const exitOf = (at: number) => at > 0 && headFor(levels[at - 1]!)?.create_open ? upOf(at - 1) ?? upOf(at) : upOf(at)
  const end = levels.length - 1
  const active = every.at(-1)
  const activeHead = active && headFor(active)
  const scope = active?.org ? organizationName : undefined
  const tabTitle = dashboardTabTitle(activeHead?.stale ? undefined : activeHead?.title, scope)
  useLayoutEffect(() => {
    if (Platform.OS === 'web' && !covered) document.title = tabTitle
  }, [tabTitle, covered])
  const lastLeaf = end >= 0 && isLeafLevel(levels, end)
  // Three panes share the width; a pair halves it.
  const third = bp.wide && levels[end]?.thirdPane === true
  function pane(at: number, sheet: boolean, first: boolean, last: boolean, away = false) {
    const level = levels[at]!
    const below = end - at
    const served = initialDocuments?.[level.documentPath]
    const earlier = served === undefined && !(level.thirdPane && level.org !== null) ? store.held(level.documentPath) : undefined
    return <Pane key={keyOf(level)} level={level} fromList={at > 0 && arrival.current!.from.includes(levels[at - 1]!.path)} mode={modes[at]!} leaf={isLeafLevel(levels, at)} sheet={sheet} aside={!sheet && Boolean(level.aside)} away={away} first={first} last={last}
      basis={sheet || last || levels[at + 1]?.aside ? undefined : third && below === 2 ? '24.3%' : third && below === 1 ? '51.4%' : `${dashboardPaneSplit[level.pane ?? 'pair']}%`} up={upOf(at)} exit={exitOf(at)}
      held={at < end && isLeafLevel(levels, at + 1)} besideEditor={levels[at - 1]?.pane === 'editor'} head={headFor(level)} bp={bp} host={host} url={url} ink={ink} labels={labels} colorScheme={colorScheme}
      initialDocument={served ?? earlier} revalidate={earlier !== undefined} arrivingDocument={arrivingDocument} titled={titled} parents={levels.slice(0, at)} store={store} beside={beside} openSearch={openSearch} />
  }
  const [failure, setFailure] = useState('')
  const leave = (to: string | null) => { if (to) host.dismiss(to).catch((cause: unknown) => setFailure(say(cause))) }
  const overlays = <>
    {failure ? <Text accessibilityRole="alert" style={{ position: 'absolute', top: 0, left: 0, right: 0, padding: 12, color: ink.accent, backgroundColor: ink.background }}>{failure}</Text> : null}
    {forms.map(level => <FormOverlay key={keyOf(level)} level={level} host={host} url={url} colorScheme={colorScheme} parents={levels} store={store} titled={titled} />)}
  </>
  // The panes are one keyed list at every width, so a change of width keeps each screen and what it holds; a level not drawn in place stays in it, hidden.
  const exit = lastLeaf ? exitOf(end) : null
  const sheetHead = lastLeaf ? headFor(levels[end]!) : undefined
  return <LinkOrigin.Provider value={host.apiBaseUrl}><View style={{ flex: 1, minHeight: 0, flexDirection: bp.lg ? 'row' : 'column' }}>
    {levels.map((_, at) => at === sheetLevel ? null : pane(at, false, at === inline[0], at === inline[inline.length - 1], !inline.includes(at)))}
    {!bp.lg && lastLeaf ? <Modal visible={!covered} transparent animationType="slide" presentationStyle="overFullScreen" onRequestClose={() => leave(exit)}>
      <LinkOrigin.Provider value={host.apiBaseUrl}>
        <Backdrop onPress={() => leave(exit)} color={sheetHead?.compact_sheet ? 'transparent' : ink.scrim} />
        {/* The sheet takes focus when it opens, as a dialog's content does, so no control inside it is drawn focused. */}
        {/* The sheet reaches the screen's foot, so its footer keeps clear of the home indicator. */}
        <SafeAreaView edges={['bottom']} accessibilityViewIsModal tabIndex={-1} role="dialog" aria-label={sheetHead?.title} {...data({ shell: 'sheet' })} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, ...(sheetHead?.compact_sheet ? { height: 352, maxHeight: '72%' } : sheetHead?.fit_sheet ? { maxHeight: '92%' } : { top: 96 }), borderTopLeftRadius: 16, borderTopRightRadius: 16, overflow: 'hidden', backgroundColor: ink.background, outlineStyle: 'solid', outlineWidth: 0 }}>
          <View style={{ alignSelf: 'center', width: 48, height: 6, borderRadius: 3, marginTop: sheetHead?.compact_sheet ? 8 : 16, backgroundColor: ink.border }} />
          {pane(end, true, true, true)}
        </SafeAreaView>
      </LinkOrigin.Provider>
    </Modal> : null}
    {overlays}
  </View></LinkOrigin.Provider>
}
