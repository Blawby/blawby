import { openingFrom, type createDocuments } from './documents'
import { writeDocuments } from '../../../../shared/dashboard-document-change'
import React, { Activity, createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { DocumentReadAddress, readRefused, refusedAt, useMessage, type RefusedRead } from '../catalog/ink'
import { BackHandler, Platform, Pressable, StyleSheet, View, type ViewStyle } from 'react-native'
import { Text } from '../Typography'
import { DialogsHidden, InModal, ModalScope, dialogOpen, useScopeModalShown } from '../Dialog'
import { ACCOUNT_CONVERSATION_LEVEL_ID, besideTarget, CONVERSATION_LEVEL_ID, dashboardAutoOpens, isLeafLevel, screenAddress, shownLevels, type DashboardLevel } from '../../../../shared/dashboard-route'
import { dashboardPaneSplit, type DashboardPresentation } from '../../../../shared/dashboard-presentation'
import { Dashboard } from '../Dashboard'
import type { CatalogHead, DashboardHost, MenuChoice, ShellWorkspace } from '../host'
import type { CatalogRow } from '../../../../shared/catalog-screen'
import type { LayoutDocument } from '../../../../shared/dashboard-layout'
import { ArrowLeft, Languages, Search, X } from '../Glyphs'
import { Picture } from '../Picture'
import { Avatar } from '../catalog/Rows'
import { LinkOrigin, useLink } from '../catalog/link'
import { MenuPopover } from '../MenuPopover'
import { data, useAt, useShown, widthNow } from './breakpoints'
import { Backdrop } from '../Backdrop'
import { KeyboardUp } from '../KeyboardSpace'
import { FailureCard, NotFound } from '../FailureCard'
import { createHeaderContent, HeaderContent, SurfaceBack, SurfaceFit, SurfaceHeader, SurfaceInset, SurfacePath } from '../SaveBar'
import { OutlineButton } from '../FormControls'
import { Button } from '../agreement/ui'
import { BlockToolbar, EditorBar } from '../EditorBar'
import { Round, SheetHandle, SheetTitle } from '../SheetHeader'
import { dashboardTabTitle } from '../../../../shared/dashboard-first-paint'

export type Ink = DashboardPresentation['light']
export const DashboardTitle = createContext<ComponentType<{ title: string }> | null>(null)
export type PaneLabels = Pick<ShellWorkspace['chrome'], 'back_label' | 'close_label' | 'more_label' | 'search_label' | 'retry_label' | 'load_failure_label' | 'page_failure_label' | 'not_found_label' | 'not_found_detail' | 'businesses_label' | 'load_failure_image' | 'screen_names'>
type Head = CatalogHead & { documentPath: string; generation: number; /** Read before a change made elsewhere. */ stale?: boolean }
type Mode = 'index' | 'pair' | 'yield'

/**
 * A screen that failed to draw, in its own pane: the pane's header and the workspace's tabs stay, and the failure says so with Try again and a way back.
 * A page of this workspace the server refused (403, 404) says so in its pane, with the way back, under the member's own tabs. An ended session or a
 * business the reader is not in goes on to the route, whose screen for it replaces the workspace; so does a failure without the workspace's words.
 */
function ScreenBoundary({ address, children, failed, fallback, refused }: { address: string; children: ReactNode; failed(cause: unknown): void; fallback(retry: () => void): ReactNode | null; refused(error: RefusedRead): ReactNode | null }) {
  return <AddressBoundary address={address} failed={error => { if (!readRefused(error)) failed(error) }} caught={(error, retry) => {
    // A refused read was reported where it was read.
    const refusal = readRefused(error)
    const shown = !refusal ? fallback(() => void retry()) : refusal.status === 401 || refusal.code === 'ORGANIZATION_NOT_FOUND' ? null : refused(refusal)
    if (shown === null) throw error
    return shown
  }}>{children}</AddressBoundary>
}

/**
 * Try again, for what a screen threw. Code that failed to download (Expo's AsyncRequireError, web only) stays failed in React's lazy, so drawing
 * again throws the same error: only a new page asks for the code again.
 */
export function retryScreen(error: Error, redraw: () => Promise<void>): Promise<void> {
  if (error.name !== 'AsyncRequireError') return redraw()
  window.location.reload()
  return Promise.resolve()
}

/** What a screen threw belongs to its address: another address draws the screen again, as Try again does, without remounting what did not fail. */
export class AddressBoundary extends React.Component<{ address: string; children: ReactNode; caught(error: Error, retry: () => Promise<void>): ReactNode; failed?(error: Error): void }, { address: string; error?: Error }> {
  state: { address: string; error?: Error } = { address: this.props.address }
  static getDerivedStateFromError(error: Error) { return { error } }
  static getDerivedStateFromProps({ address }: { address: string }, state: { address: string }) { return address === state.address ? null : { address, error: undefined } }
  componentDidCatch(error: Error) { this.props.failed?.(error) }
  private retry = () => retryScreen(this.state.error!, () => new Promise<void>(resolve => this.setState({ error: undefined }, resolve)))
  render() { return this.state.error ? this.props.caught(this.state.error, this.retry) : this.props.children }
}

/** A pane's widths when it stands alone: a single concern, a list read top to bottom, or a record's bounded summary. */
const COLUMN = { leaf: 576, reading: 768, record: 504 } as const
/** A panel beside the screen that opened it, as Airbnb's selected nights beside its calendar. */
const ASIDE = 384
/** A compact sheet: its header over cards one column wide. */
const COMPACT_SHEET = 400
const hidden = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 } as const
/** A pane frame's numbers that are counts, not lengths: the sheet's stacking order over its backdrop among them. */
const unitless: ReadonlySet<keyof ViewStyle> = new Set(['flexGrow', 'flexShrink', 'zIndex'])

/** A pane is one screen at one path: two products are two panes of the same name. */
const keyOf = (level: DashboardLevel) => level.id + ' ' + level.path + (level.id === 'booking-details' && level.beside ? ' beside' : '')

/** A screen's primary action beside its large title: filled, its picture and its label. */
function Pill({ ink, label, testID, to, disabled, onPress, children }: { ink: Ink; label: string; testID?: string; to: string; disabled?: boolean; onPress(): void; children: ReactNode }) {
  const link = useLink()
  return <Pressable accessibilityLabel={label} testID={testID} disabled={disabled} aria-disabled={disabled} {...(disabled ? { role: 'button' as const } : link(to, onPress))}
    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 12, borderRadius: 999, backgroundColor: disabled ? ink.disabled_fill : ink.text }}>
    {children}<Text numberOfLines={1} style={{ color: disabled ? ink.disabled : ink.background, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{label}</Text></Pressable>
}

/** An action with no picture in a compact header: its label, as Vue's All photos. */
function Label({ ink, label, testID, to, disabled, onPress }: { ink: Ink; label: string; testID?: string; to: string; disabled?: boolean; onPress(): void }) {
  const link = useLink()
  return <Pressable accessibilityLabel={label} testID={testID} disabled={disabled} {...(disabled ? { role: 'button' as const } : link(to, onPress))}
    style={({ hovered }: { hovered?: boolean }) => ({ height: 40, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 999, backgroundColor: hovered ? ink.muted : ink.card })}>
    <Text numberOfLines={1} style={{ color: disabled ? ink.disabled : ink.text, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{label}</Text></Pressable>
}

/** An action that opens its choices below it, as Vue's + offers adding photos or a room. */
function ActionMenu({ ink, action, choices = action.menu!, open, children }: { ink: Ink; action: CatalogRow; choices?: MenuChoice[]; open(to: string): void; children: ReactNode }) {
  const [shown, setShown] = useState(false)
  return <View style={{ zIndex: 2 }}>
    <Round ink={ink} label={action.label} testID={`dashboard-action-${action.id}`} expanded={shown} onPress={() => setShown(!shown)}>{children}</Round>
    {shown ? <MenuPopover ink={ink} choices={choices} testID={`dashboard-action-${action.id}`} top={44} choose={choice => { setShown(false); if (choice.to) open(choice.to) }} /> : null}
  </View>
}

interface PaneProps {
  level: DashboardLevel
  /** The level above this one was on screen before this address: the row was opened from its list. */
  fromList: boolean
  mode: Mode
  leaf: boolean
  /** Where it is a sheet over its index: `flex` always (the apps' sheet), `none` never, or the page's CSS value for below the pane width. */
  sheet: ViewStyle['display']
  /** A sheet the page's CSS draws on screen now: a modal dialog, which takes focus and closes on Escape. */
  dialog: boolean
  /** Drawn at a fixed width beside the screen that opened it, which keeps the rest of the frame. */
  aside: boolean
  /** Its place for the width: shown or not, its share of the row and its edge (Panes). A pane the width hides stays mounted, and reads nothing until shown. */
  frame: ViewStyle
  /** The last level of the URL, which may name a pane hidden at this width. */
  addressed: boolean
  foreground: boolean
  interactive: boolean
  /** Whether Back is drawn: on the first visible pane, below the pane width, or on a conversation with its own return address. */
  backShown: ViewStyle['display']
  /** Where Back leads, and where dismissing this level leads. */
  up: string | null
  exit: string | null
  /** Opened beside an editor's list, so it fills its side of the pair as Vue's editor panes do. */
  besideEditor: boolean
  head?: Head
  host: DashboardHost
  url: string
  /** The address this level's screen reads its own query from: the page's, or under a sheet the one it was opened from. */
  route: string
  ink: Ink
  labels?: PaneLabels
  colorScheme: 'light' | 'dark'
  initialDocument?: unknown
  served: boolean
  /** `initialDocument` was held from an earlier read, not read for this page. */
  revalidate: boolean
  arrivingDocument(path: string): Promise<unknown> | undefined
  titled(id: string, head: Head): void
  parents: readonly DashboardLevel[]
  store: ReturnType<typeof createDocuments>
  openSearch(): void
}

/** Opens what a pane names beside it, in the address's place. A reader already on the way to another screen is not taken from it: their address would be the one replaced. */
function OpensBeside({ host, to, open }: { host: DashboardHost; to: string; open(to: string): void }) {
  const navigating = host.useNavigating()
  useEffect(() => { if (!navigating) open(to) }, [to, navigating])
  return null
}

/** One level of the chain: its header from the document it reads, and the screen itself. */
function Pane({ level, fromList, mode, leaf, sheet, dialog, aside, frame, addressed, foreground, interactive, backShown, up, exit, besideEditor, head, host, url, route, ink, labels, colorScheme, initialDocument, served, revalidate, arrivingDocument, titled, parents, store, openSearch }: PaneProps) {
  const say = useMessage()
  const at = useAt()
  const frameRef = useRef<React.ComponentRef<typeof View>>(null)
  const sheetable = sheet !== 'none'
  /** A style's value as a sheet and as a pane: the page's CSS chooses where the pane is a sheet only below the pane width. */
  const asSheet = <T,>(yes: T, no: T, unitless?: boolean): T => sheet === 'flex' ? yes : sheet === 'none' ? no : at('lg', yes, no, unitless)
  const [drawn, whenShown] = useShown(frameRef, foreground || addressed && level.beside === true && level.id !== 'booking-details')
  // A hidden pane's reads (its refreshes, and the intervals its screen keeps) wait until it shows, then go out once per address.
  const held = useRef(new Map<string, Promise<unknown>>())
  const [failure, setFailure] = useState('')
  const [formCommit, setFormCommit] = useState<Parameters<NonNullable<DashboardHost['formCommit']>>[0]>()
  const [formExit, setFormExit] = useState<Parameters<NonNullable<DashboardHost['formExit']>>[0]>()
  // A pane opens on the document it had when it opened, for the path it was read for; its screen reads from there.
  const makeSeed = () => ({ path: level.documentPath, document: initialDocument, served, revalidate, generation: store.generation(level.documentPath) })
  const [seed, setSeed] = useState(makeSeed)
  if (seed.path !== level.documentPath) setSeed(makeSeed())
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
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const reads = useRef(0)
  const lastHead = useRef<Head>(undefined)
  const initial = useRef(seed)
  initial.current = seed
  const scope = useRef({ level, parents })
  scope.current = { level, parents }
  const key = keyOf(level)
  const documentPath = level.documentPath
  useEffect(() => { if (drawn) store.visit(documentPath) }, [drawn, documentPath, store])
  const arrivalRead = useRef(level.thirdPane && level.org !== null || level.id === 'stay-nights' || level.id === 'stay-night-setting' ||
    Platform.OS === 'web' && foreground && !addressed && level.id === CONVERSATION_LEVEL_ID ? level.documentPath : undefined)
  // An inbox opens a conversation as the reader arrives, never as they change its filter: a control of its own that opens the same list.
  const filtered = useRef(false)
  const paneHost = useMemo<DashboardHost>(() => ({
    ...host,
    openRoute: action => { filtered.current = level.screen === 'layout' && action.to.split('?')[0] === level.path; openingFrom(level, action.to); return host.openRoute(action) },
    formCommit: setFormCommit,
    formExit: setFormExit,
    request: (path, method, body, signal) => {
      const read = async (signal?: AbortSignal) => {
        if (method && method !== 'GET') return host.request(path, method, body, signal)
        if (path !== documentPath) return host.request(path, method, body, signal)
        const arriving = path === arrivalRead.current || level.id === 'stay-nights' || level.id === 'stay-night-setting'
        if (arriving) arrivalRead.current = undefined
        const asked = ++reads.current
        const value = await (arriving && arrivingDocument(path) || store.read(path, signal))
        // A document held from an earlier visit, or whose read a newer one follows, says what was unread then: only the latest read is reported.
        if (mounted.current && asked === reads.current && (level.screen === 'layout' || level.screen === 'today')) host.answered?.(value as LayoutDocument)
        const head = lastHead.current
        if (head?.stale && head.documentPath === path && value === initial.current.document) {
          lastHead.current = { ...head, stale: false, generation: store.generation(path) }
          titled(key, lastHead.current)
        }
        return value
      }
      if (method && method !== 'GET') return read(signal)
      // A held read can be asked for again after the pane moves: each asker tags its refusal with the address it asked from.
      const atAddress = (reading: Promise<unknown>) => reading.catch((cause: unknown) => refusedAt(cause, documentPath))
      const waiting = whenShown()
      if (!waiting) return atAddress(read(signal))
      if (signal?.aborted) return Promise.reject(signal.reason)
      const shared = held.current.get(path) ?? waiting.then(() => { held.current.delete(path); return read() })
      held.current.set(path, shared)
      if (!signal) return atAddress(shared)
      let abort: (() => void) | undefined
      return atAddress(new Promise<unknown>((settle, fail) => {
        abort = () => fail(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        shared.then(settle, fail)
      }).finally(() => {
        if (abort) signal.removeEventListener('abort', abort)
      }))
    },
    titled: screen => {
      reported.current = true
      const stale = heldHead.current
      heldHead.current = false
      lastHead.current = { ...screen, documentPath, generation: store.generation(documentPath), stale }
      titled(key, lastHead.current)
      store.presented(documentPath, initial.current.path === documentPath && initial.current.served ? initial.current.document : undefined)
    },
    loaded: document => {
      reported.current = true
      const stale = heldHead.current
      heldHead.current = false
      lastHead.current = { title: document.screen.title, auto_open: document.screen.auto_open, back_to: document.screen.back_to, fit_sheet: document.screen.fit_sheet, owns_header: true, documentPath, generation: store.generation(documentPath), stale }
      titled(key, lastHead.current)
      store.presented(documentPath, initial.current.path === documentPath && initial.current.served ? initial.current.document : undefined)
    },
    // A leaf that saved or was dismissed leaves for its index.
    closed: () => {
      if (current.current.leaf && current.current.exit) host.dismiss(current.current.exit).catch(report)
    },
    changed: (extra, returnTo) => {
      host.changed?.({ ...writeDocuments(scope.current.level, scope.current.parents, host.organizationId, extra), writer }, returnTo)
    },
    subscribeRefresh: listener => {
      const inbox = level.tab === 'messages' && level.screen === 'layout'
      const stop = host.subscribeRefresh(reason => {
        if (reason !== 'message') store.refreshed(documentPath)
        if (inbox) store.messaged(documentPath)
        listener(reason)
      }, inbox)
      const local = store.subscribe(writer, documentPath, () => listener('document'))
      return () => { stop(); local() }
    },
  }), [host, key, documentPath, titled, level.tab, level.screen, arrivingDocument, store, writer, whenShown])

  const query = new URLSearchParams(url.split('?')[1] ?? '')
  // The width is read as the row opens.
  const besideAt = (to: string) => widthNow('lg') ? besideTarget(level, to, widthNow('wide'), fromList) : undefined
  const create = head && reported.current && !head.stale ? head.create_open : undefined
  const target = create ?? (head && reported.current && !head.stale && dashboardAutoOpens(level, url) ? head.auto_open : undefined)
  const been = useRef(false)
  if (!addressed) been.current = true
  // A record being made opens its first step at every width; beside an empty pane an index opens the row its document names. Back still leaves the index.
  const openTarget = (opens: string) => {
    if (query.has('editMode') || filtered.current || level.autoOpenOnce && been.current) return
    const target = create ? opens : besideAt(opens)
    if (!target || target.split('?')[0] === level.path) return
    openingFrom(level, target)
    host.openRoute({ to: target, presentation: 'page', replace: true }).catch(report)
  }
  // Focus goes only to a pane on screen: the width decides which panes those are.
  const focusTitle = () => {
    const frame = frameRef.current as unknown as Element | null
    if (frame?.getClientRects().length) (title.current as unknown as { focus?(): void } | null)?.focus?.()
  }
  // A panel takes focus as it opens, and a sheet as it becomes one, so the keyboard is in it, and Escape closes it.
  useEffect(() => { if (Platform.OS === 'web' && (aside || dialog)) focusTitle() }, [aside, dialog])
  const escape = (aside || dialog) && exit && Platform.OS === 'web' ? { onKeyDown: (event: { nativeEvent: { key: string } }) => { if (event.nativeEvent.key === 'Escape' && !dialogOpen()) host.dismiss(exit).catch(report) } } : {}
  // Focus comes back to a level when what it opened closes, wherever that was drawn.
  const previous = useRef(foreground)
  useEffect(() => {
    const before = previous.current
    previous.current = foreground
    if (Platform.OS === 'web' && foreground && !before) focusTitle()
  }, [foreground])

  // A conversation and an article's canvas have their own header rows, known from the address: the pane draws them before the screen is read.
  const conversing = level.id === CONVERSATION_LEVEL_ID || level.id === ACCOUNT_CONVERSATION_LEVEL_ID
  const writes = level.id === 'blog-article'
  const headerContent = useMemo(createHeaderContent, [])
  const ownsHeader = conversing || level.screen === 'today' || level.screen === 'layout' || head?.owns_header === true
  const fill = ownsHeader || level.screen === 'insights' || level.screen === 'agreement_sign' || level.screen === 'agreement_prepare'
  const column = besideEditor || head?.steps_beside ? undefined : level.column ?? (level.screen === 'catalog' && !leaf ? 'reading' : undefined)
  const record = column === 'record'
  const capped = !column || column === 'frame' || leaf || mode === 'pair' && !record ? undefined : column
  const maxWidth = !capped ? undefined : capped === 'record' ? COLUMN.record : at('lg', undefined, COLUMN[capped])
  const gutter = at('sm', 16, 24)
  const backTo = level.over ?? head?.back_to ?? up
  const large = at('lg', 24, 32)
  // A title takes focus only to move the keyboard into its pane; it is no control, so it draws no focus ring, as the sheet's own frame does not.
  const heading = { color: ink.text, outlineStyle: 'solid' as const, outlineWidth: 0, fontWeight: '600' as const }
  const open = (to: string) => void host.openRoute({ to, presentation: 'page' }).catch(report)
  // An action whose destination is already open beside it, as Add availability while its form is, is drawn off; one that changes this level's own state, as Manage photos, is not.
  const here = url.split('?')[0]
  const opened = (to?: string) => Boolean(to) && to!.split('?')[0] === here && to!.split('?')[0] !== level.path
  // Translate opens this level's own translations: a deeper level open beside it is closed, so only this level's sheet opens.
  const translateTo = head?.translate ? (() => { const [path, query] = url.split('?') as [string, string | undefined]; const next = new URLSearchParams(path === level.path ? query : ''); next.delete('locale'); next.set('editMode', 'translations'); return `${level.path}?${next}` })() : undefined
  // Below md a compact header keeps one of the screen's actions beside its title and puts the others under More, decided by how many there are:
  // two fit, and three beside a tab root's large title, which has no Back, so those never make a More, and Translate, the level's own, stays beside them; once there is a More, Translate is its first choice.
  // From md every action shows, as before.
  // The account's avatar is not one of them: it always draws, and is neither counted nor kept. Where they do not fit, the one kept is the first
  // drawn as its picture, so a label's width does not take the title's line.
  const shownBelowMd = (head?.header_actions ?? []).filter(action => !action.wide_only && !action.avatar && (action.menu || action.to))
  const kept = shownBelowMd.find(action => action.icon) ?? shownBelowMd[0]
  const tabRoot = !leaf && !record && !(backTo && head?.back_style !== 'button')
  const moved = shownBelowMd.length > (tabRoot ? 3 : 2) ? shownBelowMd.filter(action => action !== kept) : []
  const movedIds = new Set([...moved.length && translateTo ? ['translate'] : [], ...moved.map(action => action.id)])
  // A moved menu is a group under its own name, its choices with their own pictures; a moved action is one choice with its own.
  const moreChoices = [...moved.length && translateTo ? [{ id: 'translate', label: head!.translate!, icon: 'i-lucide-languages', to: translateTo, testID: 'dashboard-action-more-translate' }] : [],
    ...moved.flatMap((action): MenuChoice[] => action.menu
    ? action.menu.map(choice => ({ ...choice, id: `${action.id}-${choice.id}`, group: action.label, testID: `dashboard-action-${action.id}-${choice.id}` }))
    : [{ id: action.id, label: action.label, icon: action.icon, to: action.to, disabled: opened(action.to) || undefined, testID: `dashboard-action-more-${action.id}` }])]
  const more = (compact: boolean) => compact && moved.length && labels ? <View key="more" style={{ display: at('md', 'flex', 'none') }}>
    <ActionMenu ink={ink} action={{ id: 'more', label: labels.more_label }} choices={moreChoices} open={open}><Picture name="i-lucide-ellipsis" size={20} color={ink.text} /></ActionMenu></View> : null
  // An action that moved under More below md is drawn where it was from md.
  const placed = (compact: boolean, id: string, element: ReactNode) => compact && movedIds.has(id) ? <View key={id} style={{ display: at('md', 'none', 'flex') }}>{element}</View> : element
  const translateButton = translateTo ? <Round ink={ink} label={head!.translate!} testID="dashboard-translate" to={translateTo} onPress={() => open(translateTo)}><Languages size={20} color={ink.text} /></Round> : null
  const translate = (compact: boolean) => translateButton && placed(compact, 'translate', translateButton)
  // Beside a large title one action is a filled pill with its label; several, and any in a compact header, are their round pictures, or a label where one has none.
  // A compact sheet's controls are filled as the calendar's own round buttons.
  const roundFill = head?.compact_sheet ? ink.border : ink.card
  const headerActions = (pill: boolean) => [...(head?.header_actions ?? []).map(action => placed(!pill, action.id, headerAction(pill, action))), more(!pill)]
  const headerAction = (pill: boolean, action: CatalogRow) => {
    const target = action.to ?? action.external_url
    const off = opened(action.to)
    if (action.menu) return <ActionMenu key={action.id} ink={ink} action={action} open={open}>{action.icon ? <Picture name={action.icon} size={20} color={ink.text} /> : null}</ActionMenu>
    if (!target) return null
    if (action.wide_only) return <View key={action.id} style={{ display: at('md', 'none', 'flex') }}>
      <Round ink={ink} label={action.label} testID={`dashboard-action-${action.id}`} to={target} disabled={off}
        onPress={() => void host.openRoute({ to: target, presentation: action.external_url ? 'external' : 'page' }).catch(report)}>
        {action.icon ? <Picture name={action.icon} size={20} color={ink.text} /> : null}
      </Round>
    </View>
    if (!action.to) return null
    if (action.avatar) {
      const avatar = <Round key={action.id} ink={ink} label={action.label} to={action.to} onPress={() => open(action.to!)}>
        <Avatar image={action.image} label={action.summary ?? action.label} size={action.image_size ?? 32} ink={ink} /></Round>
      // The top bar carries the account from the tablet width.
      return <View key={action.id} style={{ display: at('md', 'flex', 'none') }}>{avatar}</View>
    }
    if (pill) return <Pill key={action.id} ink={ink} label={action.label} testID={`dashboard-action-${action.id}`} to={action.to} disabled={off} onPress={() => open(action.to!)}>
      {action.icon ? <Picture name={action.icon} size={20} color={off ? ink.disabled : ink.background} /> : null}</Pill>
    if (action.icon) return <Round key={action.id} ink={ink} fill={roundFill} label={action.label} testID={`dashboard-action-${action.id}`} to={action.to} disabled={off} onPress={() => open(action.to!)}><Picture name={action.icon} size={20} color={off ? ink.disabled : ink.text} /></Round>
    return <Label key={action.id} ink={ink} label={action.label} testID={`dashboard-action-${action.id}`} to={action.to} disabled={off} onPress={() => open(action.to!)} />
  }
  // A form's Save, and Publish beside it as the primary action, in whichever header the form is drawn under.
  const commit = formCommit ? <>
    <Button testID="catalog-save" ink={ink} primary={!formCommit.publish} label={formCommit.label} disabled={formCommit.disabled} busy={formCommit.busy} onPress={formCommit.run} />
    {formCommit.publish ? <Button testID="catalog-publish" ink={ink} primary label={formCommit.publish.label} disabled={formCommit.publish.disabled || formCommit.busy} onPress={formCommit.publish.run} /> : null}
  </> : null
  const actions = (pill: boolean) => <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, minWidth: 40 }}>
    {head?.palette && labels ? <Round ink={ink} label={head.palette.title} testID="dashboard-search" onPress={openSearch}><Search size={20} color={ink.text} /></Round> : null}
    {translate(!pill)}
    {headerActions(pill)}
    {commit}
  </View>
  const titleLink = useLink()
  const titleProps = { ref: title, role: 'heading' as const, 'aria-level': 1, tabIndex: -1 as const }
  // A compact header's title is read whole: it starts at its own width, so where it and the actions cannot share one row the actions move to a row under it.
  const wholeTitle = { flexGrow: 1, flexShrink: 1, flexBasis: 'auto' as const, minWidth: 0 }
  // Below md a large title keeps to one line and ends in an ellipsis where it is longer; from md it is drawn as before.
  const oneLine = Platform.OS === 'web'
    ? { style: { whiteSpace: at('md', 'nowrap', 'pre-wrap'), overflow: at('md', 'hidden', 'visible'), textOverflow: at('md', 'ellipsis', 'clip') } as object }
    : { numberOfLines: at<number | undefined>('md', 1, undefined), style: {} }
  const backControl = (to: string) => labels ? <Round ink={ink} fill={roundFill} label={labels.back_label} testID="dashboard-navbar-back" to={to}
    onPress={() => void host.dismiss(to).catch(report)}><ArrowLeft size={20} color={ink.text} /></Round> : null
  const leaveSteps = head?.in_steps && !leaf && backTo && labels ? <Round ink={ink} label={labels.close_label} testID="dashboard-navbar-close" to={backTo} onPress={() => void host.dismiss(backTo).catch(report)}><X size={20} color={ink.text} /></Round> : null
  const back = leaveSteps ?? (backTo ? <View style={{ display: backShown }}>{backControl(backTo)}</View> : null)
  // A large title stands over its capped column, not against the pane's edge. The column's own gutter is inside it for a catalog and outside it otherwise.
  const columnTitle = capped && maxWidth ? { width: '100%' as const, alignSelf: 'center' as const, maxWidth: level.screen === 'catalog' ? maxWidth
    : capped === 'record' ? at('sm', COLUMN.record + 32, COLUMN.record + 48) : at('lg', undefined, COLUMN[capped] + 48) } : null
  const closesForm = formCloses(level, head, leaf)
  // A leaf with an explicit opener has a Back link. Sheets, asides and editors keep Close.
  const openerBack = leaf && level.over !== undefined && !level.sheet && !aside && !closesForm ? back : null
  const closeControl = !openerBack && (sheetable || aside || leaf && closesForm) && labels && exit ? <Round ink={ink} fill={roundFill} label={labels.close_label} testID="dashboard-navbar-close" to={exit} onPress={() => void host.dismiss(exit).catch(report)}><X size={20} color={ink.text} /></Round> : null
  // Panels and forms with their own dismissal close at every width.
  const closeShown = aside || closesForm ? 'flex' : sheet
  const close = closeControl && closeShown !== 'flex' ? <View style={{ display: closeShown }}>{closeControl}</View> : closeControl
  // A sheet or panel one step into what it opened goes back to that step; Close still leaves it.
  // Its own Back at every width: beside the screen that opened it a panel is not the first pane, and still steps back to the step before.
  const step = close && stepOf(head, exit)
  const stepBack = step ? backControl(step) : null
  const pill = { flexShrink: 1, minHeight: 40, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, backgroundColor: roundFill } as const
  const pillText = <Text {...titleProps} style={[heading, { fontSize: 14, lineHeight: 20 }]}>{head?.title ?? ''}</Text>
  // A compact sheet is headed at its end by what it is of, as a pill, then its actions and Close, as Airbnb's selected nights.
  const compactRoot = leaf && head?.compact_sheet && !stepBack
  // A screen that is only writing has its own bar, and the chosen block's tools under it where they do not fit over the block.
  const block = formCommit?.editor?.block
  const writing = writes ? <>
    <Text {...titleProps} style={hidden}>{head?.title ?? ''}</Text>
    <EditorBar ink={ink} bar={head?.editor_bar} commit={formCommit} back={back} open={open} settingsOpen={mode !== 'index'} closeSettings={() => void host.dismiss(level.path).catch(report)} />
    {block ? <View style={{ zIndex: 1, display: at('lg', 'flex', 'none') }}><BlockToolbar ink={ink} controls={block} /></View> : null}
  </> : null
  const conversationHeader = conversing ? <>
    <Text {...titleProps} aria-hidden style={hidden}>{head?.title ?? ''}</Text>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8, minHeight: 56, borderBottomWidth: 1, borderColor: ink.border }}>
      {back}
      <HeaderContent content={headerContent} />
    </View>
  </> : null
  // A setup's step names itself over its fields, so its header holds only Save & exit, at its end. Its height is kept while the form is read.
  const header = head?.steps_beside ? null : head?.step_heading ? <View style={{ zIndex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', minHeight: 64, paddingVertical: 12, paddingHorizontal: gutter }}>
    {formExit ? <OutlineButton pill ink={ink} testID="catalog-exit" label={formExit.label} disabled={formExit.disabled} onPress={formExit.run} /> : null}
  </View> : writing ? writing : conversationHeader ? conversationHeader : compactRoot ? <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, paddingHorizontal: gutter, paddingTop: asSheet(4, 16), paddingBottom: 8 }}>
      {head.title_to ? <Pressable {...titleLink(head.title_to, () => void host.openRoute({ to: head.title_to!, presentation: 'page' }).catch(report))} style={pill}>{pillText}</Pressable> : <View style={pill}>{pillText}</View>}
      {headerActions(false)}
      {openerBack ?? close}
    </View>
    : ownsHeader ? <Text {...titleProps} aria-hidden style={hidden}>{head?.title ?? ''}</Text>
    // A sheet over the screen it was opened from: its way out and its actions on one row, over its title in large type. An artwork panel carries the title itself.
    : level.sheet ? <View style={{ paddingHorizontal: gutter, paddingTop: 16, paddingBottom: 8, gap: 16 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 40 }}>
        {stepBack ?? close}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>{translate(true)}{headerActions(false)}{commit}</View>
      </View>
      {head?.artwork_style || head?.heading_in_content ? <Text {...titleProps} aria-hidden style={hidden}>{head.title}</Text>
        : <Text {...titleProps} style={[heading, { fontSize: 28, lineHeight: 36 }]}>{head?.title ?? ''}</Text>}
    </View>
    : leaf ? <View style={[{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', rowGap: 8, paddingHorizontal: gutter, ...(head?.compact_sheet
      ? { columnGap: 8, paddingTop: 4, paddingBottom: 4 } : { columnGap: 12, paddingTop: gutter, paddingBottom: 8 }) }, columnTitle]}>
      <SheetTitle ink={ink} title={head?.heading_in_content ? '' : head?.title ?? ''} leave={openerBack ?? stepBack ?? close} compact={head?.compact_sheet} heading={{ ...titleProps, 'aria-hidden': head?.heading_in_content }} />
      {head?.header_actions?.length || commit
        // A sheet's or panel's own actions sit at its header's end, as a page's do, beside Close where Back took its place.
        ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>{translate(true)}{headerActions(false)}{commit}{stepBack ? close : null}</View>
        : translateButton ?? (stepBack ? close : openerBack || close ? <View style={{ width: 40, display: openerBack ? 'flex' : closeShown }} /> : null)}
    </View>
      // A pushed level centres its compact title between Back and its actions on one row; a record beside its parent starts the row with its title. A header stacks over
      // the content under it, so an action's menu opens over the page.
      : record ? <View style={{ zIndex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: 64, paddingVertical: 12, paddingHorizontal: gutter, borderBottomWidth: head?.title_in_body ? 0 : 1, borderBottomColor: ink.border }}>
        {/* A long title wraps, and its actions move under it, beside the close button, which stays on the title's first line. */}
        <View style={{ flex: 1, minWidth: 0, minHeight: 40, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', columnGap: 12, rowGap: 8 }}>
          <Text {...titleProps} style={head?.title_in_body ? hidden : [heading, wholeTitle, { fontSize: 20 }]}>{head?.title ?? ''}</Text>
          {head?.palette || head?.header_actions?.length || translateButton || commit ? <View style={{ marginLeft: 'auto' }}>{actions(false)}</View> : null}
        </View>
        {/* A record closes back to the screen it was opened from; one with no list above it in its address names itself, so the app can tell which that was. */}
        {backTo && labels ? <Round ink={ink} label={labels.close_label} testID="dashboard-record-close" to={backTo}
          onPress={() => void host.dismiss(backTo, level.back === undefined ? undefined : level.path).catch(report)}><X size={20} color={ink.text} /></Round> : null}
      </View>
      : backTo && head?.back_style !== 'button' ? <View style={{ zIndex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 8, minHeight: 64, paddingVertical: 12, paddingHorizontal: gutter }}>
        <View style={[wholeTitle, { flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
          <View style={{ minWidth: 40 }}>{back}</View>
          {/* Performance and its pages lead with a large title at the start of the row, as Airbnb's do. */}
          <Text {...titleProps} style={[heading, wholeTitle, level.screen === 'insights' ? { fontSize: 24, lineHeight: 32 } : { fontSize: 16, textAlign: 'center' }]}>{head?.title ?? ''}</Text>
        </View>
        <View style={{ marginLeft: 'auto' }}>{actions(false)}</View>
      </View>
        // A tab root opens on its large title with its actions on the same row.
        : <View style={[{ zIndex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 16, paddingHorizontal: gutter, paddingTop: gutter, paddingBottom: 8 }, columnTitle]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text {...titleProps} numberOfLines={oneLine.numberOfLines} style={[heading, { fontSize: large, lineHeight: at('lg', 32, 40) }, oneLine.style]}>{head?.title ?? ''}</Text>
          </View>
          {actions(shownBelowMd.length < 2)}
        </View>
  // A catalog takes its inset as a number: its save bar reaches the pane's edges by it.
  const inside = level.screen === 'catalog' && !fill
  const padding = fill ? 0 : record ? 24 : gutter
  // A sheet as tall as its content: each layer takes the height of what it holds instead of filling the sheet.
  const fitted = sheetable && Boolean(head?.fit_sheet)
  const filling = fitted ? { flexGrow: asSheet(0, 1, true), flexShrink: 1, flexBasis: asSheet<'auto' | 0>('auto', 0) } : { flex: 1 }
  const name = level.name === undefined ? undefined : labels?.screen_names[level.name]
  const unreadable = labels && { title: name ? labels.load_failure_label.replace('{name}', name) : labels.page_failure_label, image: labels.load_failure_image, retry_label: labels.retry_label }
  // The way out of a screen that failed to draw: the step it came from, else the business's Today.
  const way = backTo ?? exit ?? (level.org ? `/dashboard/${encodeURIComponent(level.org)}` : '/dashboard')
  const screenFailure = (retry: () => void) => labels && unreadable ? <View style={{ flex: 1, alignItems: 'center', justifyContent: asSheet('flex-start', 'center'), padding: asSheet(gutter, 0) }}>
    <FailureCard testID="dashboard-screen-failure" origin={host.apiBaseUrl} ink={ink} failure={{ ...unreadable, message: unreadable.title, retry,
      back: { label: labels.back_label, go: () => void host.dismiss(way).catch(report) } }} />
  </View> : null
  // A refused screen that is itself the way out has nowhere to go back to: it offers the reader's businesses, as an unknown workspace does.
  const screenRefused = ({ details }: RefusedRead) => {
    if (!labels) return null
    const to = details.return_to ?? way
    const back = to === level.path
      ? { label: labels.businesses_label, go: () => void host.dismiss('/dashboard/select-organization').catch(report) }
      : { label: labels.back_label, go: () => void host.dismiss(to).catch(report) }
    return <View style={{ flex: 1, alignItems: 'center', justifyContent: asSheet('flex-start', 'center'), padding: asSheet(gutter, 0) }}>
      <NotFound origin={host.apiBaseUrl} ink={ink} title={labels.not_found_label} detail={details.detail ?? labels.not_found_detail} back={back} />
    </View>
  }
  return <View ref={frameRef} nativeID={`dashboard-panel-${level.id}`} {...data(dialog ? { shellPane: mode, shell: 'sheet' } : { shellPane: mode })} {...escape} {...aside && { role: 'complementary' as const, 'aria-label': head?.title }} {...dialog && { role: 'dialog' as const, 'aria-modal': true, 'aria-label': head?.title }} style={[{ minWidth: 0, minHeight: 0, backgroundColor: ink.background, borderRightColor: ink.border }, frame]}>
    {target && addressed && interactive ? <OpensBeside host={host} to={target} open={openTarget} /> : null}
    {sheetable && !level.sheet ? <SheetHandle ink={ink} display={sheet} compact={head?.compact_sheet} /> : null}
    {header}
    {/* A catalog draws the pane's side and bottom padding inside its own scroll (SurfaceInset), so its form footer spans the pane. */}
    <View style={{ ...filling, minHeight: 0, ...inside ? { paddingTop: head?.steps_beside ? 0 : head?.compact_sheet ? 4 : padding } : { padding } }}>
      {/* A capped column sits in the middle of its pane, under its centred title, as Airbnb's account pages do. */}
      <View style={[{ ...filling, minHeight: 0, width: '100%' }, maxWidth ? { maxWidth, alignSelf: 'center' as const } : null]}>
        {/* The level's one muted sentence under its header, as Vue's photo tour says how it is managed, 32 px above the content. */}
        {!ownsHeader && head?.lead ? <Text style={{ color: ink.secondary, fontSize: head.compact_sheet ? 13 : 16, lineHeight: head.compact_sheet ? 18 : 24, marginBottom: head.compact_sheet ? 8 : 32, paddingHorizontal: inside ? padding : 0 }}>{head.lead}</Text> : null}
        {failure ? <Text accessibilityRole="alert" style={{ color: ink.accent, paddingBottom: 12, paddingHorizontal: inside ? padding : 0 }}>{failure}</Text> : null}
        {/* Everything here reads through the pane's request, which tags a refusal with this address. */}
        <DocumentReadAddress.Provider value={documentPath}><SurfacePath.Provider value={interactive ? level.path : undefined}>
        {drawn ? <ScreenBoundary address={documentPath} failed={cause => void host.reportError(cause, 'Dashboard screen')} fallback={screenFailure} refused={screenRefused}>
          <SurfaceHeader.Provider value={conversing ? headerContent : null}><SurfaceBack.Provider value={stepBack ?? close ?? back}><SurfaceInset.Provider value={inside ? padding : 0}><SurfaceFit.Provider value={fitted ? { column: filling, scroll: { flexGrow: asSheet(0, 1, true) } } : undefined}><Dashboard screen={level.screen} documentPath={level.documentPath} host={paneHost} route={route} colorScheme={colorScheme} initialDocument={seeded ? seed.document : undefined} served={seeded && seed.served} revalidate={seeded && seed.revalidate} unreadable={unreadable}
            deferLayout={Platform.OS === 'web' && foreground && (level.id === 'today' || level.id === 'organization-messages') && !(seeded && seed.served)} /></SurfaceFit.Provider></SurfaceInset.Provider></SurfaceBack.Provider></SurfaceHeader.Provider>
        </ScreenBoundary> : null}
        {/* The guest page of what this level edits, over the whole screen while the URL names it. */}
        {drawn && level.preview && query.get('editMode') === 'preview' ? <View style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
          <Dashboard screen="preview" documentPath={level.documentPath} host={paneHost} route={route} colorScheme={colorScheme} initialDocument={seeded ? seed.document : undefined} served={seeded && seed.served} revalidate={seeded && seed.revalidate} unreadable={unreadable} />
        </View> : null}
        </SurfacePath.Provider></DocumentReadAddress.Provider>
      </View>
    </View>
  </View>
}

/** Where a sheet over the screen it was opened from stands: the whole of a phone, and the middle of the page from the pane width. */
const overPlace = (at: ReturnType<typeof useAt>): ViewStyle => ({ top: 0, margin: at<ViewStyle['margin']>('lg', 0, 'auto'), width: '100%', maxWidth: at<ViewStyle['maxWidth']>('lg', '100%', 576),
  height: at<ViewStyle['height']>('lg', '100%', '88%'), maxHeight: at<ViewStyle['maxHeight']>('lg', '100%', 920), borderRadius: at('lg', 0, 16) })

/** The step a sheet or panel goes back to before it closes, when its document names a step distinct from the exit. */
const stepOf = (head: Head | undefined, exit: string | null) =>
  !head?.stale && head?.back_to && exit && head.back_to.split('?')[0] !== exit.split('?')[0] ? head.back_to : null
const formCloses = (level: DashboardLevel | undefined, head: Head | undefined, leaf: boolean) =>
  head?.in_steps || (leaf && level?.over !== undefined && head?.single_step_form)


/**
 * The levels of a dashboard URL as panes: an index is the whole screen with nothing open, the left column once a child is, and it steps aside when a
 * grandchild owns both columns. Below the pane width a pair is one screen at a time, and a leaf is a sheet over its index.
 */
/** The levels the last drawn address showed, across every shell this app has mounted. */
let lastShown: readonly string[] = []

function NativePane({ shown, coveredStep, underSheet, sheet, title, style, children }: {
  shown: boolean; coveredStep: boolean; underSheet: boolean; sheet: boolean; title?: string; style: ViewStyle; children: ReactNode
}) {
  const hidden = useContext(DialogsHidden)
  const parent = useContext(ModalScope)
  const scope = useMemo(() => ({ parent }), [parent])
  const modalShown = useScopeModalShown(scope)
  const concealed = !shown || coveredStep
  const dismissing = concealed && modalShown
  // Fabric detaches a display:none subtree. Keep the modal host attached until UIKit reports dismissal.
  return <Activity mode={shown || dismissing ? 'visible' : 'hidden'}>
    <ModalScope.Provider value={scope}>
      <DialogsHidden.Provider value={hidden || concealed}>
        <InModal.Provider value={sheet ? 'sheet' : false}>
          <View accessibilityElementsHidden={underSheet || concealed} importantForAccessibility={underSheet || concealed ? 'no-hide-descendants' : 'auto'}
            pointerEvents={concealed ? 'none' : undefined} accessibilityViewIsModal={sheet && !concealed} role={sheet ? 'dialog' : undefined} aria-label={sheet ? title : undefined}
            style={[style, dismissing ? [StyleSheet.absoluteFill, { display: 'flex', opacity: 0 }] : coveredStep && { display: 'none' }]}>
            {children}
          </View>
        </InModal.Provider>
      </DialogsHidden.Provider>
    </ModalScope.Provider>
  </Activity>
}

export const Panes = memo(function Panes({ host, url, levels, arrangement, foreground, ink, labels, colorScheme, initialDocuments, pendingDocument, store, arrivingDocument, covered, menuTo, organizationName, openSearch, native }: {
  host: DashboardHost
  url: string
  levels: readonly DashboardLevel[]
  arrangement: ReturnType<typeof shownLevels>
  foreground: number
  ink: Ink
  labels?: PaneLabels
  colorScheme: 'light' | 'dark'
  initialDocuments?: Readonly<Record<string, unknown>>
  pendingDocument?: { path: string; preview: unknown }
  /** A document the shell already read for a path, drawn while the pane reads it again. */
  store: ReturnType<typeof createDocuments>
  arrivingDocument(path: string): Promise<unknown> | undefined
  covered?: boolean
  /** The Menu a destination root exits to. */
  menuTo?: string
  organizationName?: string
  openSearch(): void
  native?: { top: number; bottom: number; before: number; after: number; initial: boolean; overOpener: boolean; coveredSheet: boolean }
}) {
  const say = useMessage()
  const at = useAt()
  const hidden = useContext(DialogsHidden)
  const [heads, setHeads] = useState<Record<string, Head>>({})
  const titled = useCallback((id: string, head: Head) => setHeads(all => ({ ...all, [id]: head })), [])
  useLayoutEffect(() => {
    const paths = new Map(levels.map(level => [keyOf(level), level.documentPath]))
    setHeads(all => {
      const open = Object.entries(all).filter(([id, head]) => paths.get(id) === head.documentPath)
      return open.length === Object.keys(all).length ? all : Object.fromEntries(open)
    })
  }, [levels])
  const search = url.includes('?') ? url.slice(url.indexOf('?')) : ''
  // The levels on screen at the previous address, kept per address so a pane's later renders still know where its row was opened from. The
  // record is the module's, not this shell's: the apps push a new shell for each screen, and the screen under it is where the row was chosen.
  // Only the shell on top writes it, so a covered screen drawing again (its focus changing) cannot overwrite where the reader is.
  const arrival = useRef<{ url: string; from: readonly string[] }>(undefined)
  if (arrival.current?.url !== url) arrival.current = { url, from: lastShown }
  if (!covered) lastShown = levels.map(level => level.path)
  // Back is the level's declared exit (the Menu, or a path under its scope) or the level above it, at the address that screen declares: a calendar
  // is left for the same calendar, and the level's own query stays behind with it.
  function upOf(at: number): string | null {
    const level = levels[at]!
    if (level.over !== undefined) return level.over
    const scope = level.path.split('/').slice(0, 3).join('/')
    const path = level.back === 'menu' ? menuTo ?? null : level.back !== undefined ? (level.back ? `${scope}/${level.back}` : scope) : levels[at - 1]?.path ?? null
    return path === null ? null : screenAddress(path, new URLSearchParams(search), level.query)
  }
  // Dismissing a step of a record being made leaves the making, for where its index's own Back goes.
  // A level keeps the head its screen last reported across a change to its document, marked stale until the screen reports again: its title and
  // header still draw, as a screen that does not re-report (a calendar) would otherwise lose them, but no row opens from it.
  const headFor = (level: DashboardLevel) => {
    const head = heads[keyOf(level)]
    if (head?.documentPath !== level.documentPath) return undefined
    return head.generation === store.generation(level.documentPath) ? head : { ...head, stale: true }
  }
  const exitOf = (at: number) => {
    const parent = at > 0 ? headFor(levels[at - 1]!) : undefined
    if (parent && !parent.stale && parent.create_open) return upOf(at - 1) ?? upOf(at)
    return upOf(at)
  }
  const end = levels.length - 1
  const last = levels[end]
  const opener = last?.over
  const backdrop = opener && levels.some(level => level.path === opener.split('?')[0]) ? opener : undefined
  const active = levels[foreground]
  const activeHead = active && headFor(active)
  const scope = active?.org ? organizationName : undefined
  const Title = useContext(DashboardTitle)
  const lastLeaf = end >= 0 && isLeafLevel(levels, end)
  // Below the pane width a leaf is a sheet over its index. On the web the page's CSS draws it as one, so a leaf opened wide becomes a sheet as the
  // window narrows and a pane again as it widens; `dialog` is only what CSS cannot say, that the sheet is modal.
  const web = Platform.OS === 'web'
  // A level that is a sheet at every width fills a phone and stands centred over the page from the pane width.
  const over = Boolean(levels[end]?.sheet)
  const dialog = arrangement.sheet >= 0
  const nativeSheet = native && dialog && !native.coveredSheet
  // The keyboard covers the tab bar and the device's inset, so nothing is kept clear for them while it is up.
  const keyboardUp = useContext(KeyboardUp)
  const foot = native && !keyboardUp ? { inset: native.bottom, bar: native.after } : { inset: 0, bar: 0 }
  const sheetHead = lastLeaf ? headFor(levels[end]!) : undefined
  const sheetSize: ViewStyle = sheetHead?.compact_sheet ? { height: COMPACT_SHEET, maxHeight: '72%' } : sheetHead?.fit_sheet ? { maxHeight: '92%' } : { top: 96 }
  const sheetFrame: ViewStyle = { display: 'flex', position: 'fixed' as 'absolute', left: 0, right: 0, bottom: 0, zIndex: 10, borderRightWidth: 0,
    borderTopLeftRadius: 16, borderTopRightRadius: 16, overflow: 'hidden', flexGrow: 1, flexShrink: 1, flexBasis: 0,
    ...sheetSize, ...sheetHead?.fit_sheet && !sheetHead.compact_sheet && { flexGrow: 0, flexBasis: 'auto' } }
  const overFrame: ViewStyle = { display: 'flex', position: 'fixed' as 'absolute', left: 0, right: 0, bottom: 0, zIndex: 10, borderRightWidth: 0, overflow: 'hidden', ...overPlace(at) }
  // The panes on screen in each arrangement the page's CSS chooses between: below the pane width the deepest index, under the leaf's sheet where
  // there is one, from it every level that does not step aside, and from the three-pane width the same with a third pane beside.
  const arrangements = { phone: { inline: shownLevels(levels, false, false).inline, third: false },
    lg: { inline: shownLevels(levels, true, false).inline, third: false }, wide: { inline: shownLevels(levels, true, true).inline, third: levels[end]?.thirdPane === true } }
  const modes = shownLevels(levels, true, true).modes
  type Arrangement = typeof arrangements.phone
  const across = <T,>(value: (arrangement: Arrangement) => T, unitless?: boolean): T => at('lg', value(arrangements.phone), at('wide', value(arrangements.lg), value(arrangements.wide), unitless), unitless)
  /** A pane's place in an arrangement: whether it shows, its share of the row (three panes share the width; a pair halves it) and its edge. */
  const place = (index: number, { inline, third }: Arrangement): ViewStyle => {
    const level = levels[index]!
    if (web && lastLeaf && index === end && inline === arrangements.phone.inline) return sheetFrame
    const last = inline.at(-1) === index
    const below = end - index
    const width: ViewStyle['width'] = level.aside ? ASIDE : inline === arrangements.phone.inline || last || levels[index + 1]?.aside ? undefined
      : third && below === 2 ? '28%' : third && below === 1 ? '44%' : `${dashboardPaneSplit[level.pane ?? 'pair']}%` as const
    return { display: inline.includes(index) ? 'flex' : 'none', position: 'relative', borderRightWidth: last ? 0 : 1,
      // The screen a compact sheet covers ends just under the sheet's rounded top, which also covers the 64 px bar, so all of it can be scrolled into view.
      ...sheetHead?.compact_sheet && index === end - 1 && inline === arrangements.phone.inline ? { marginBottom: COMPACT_SHEET - 64 - 24 } : {},
      ...width === undefined ? { flexGrow: 1, flexShrink: 1, flexBasis: 0 } : { width, flexGrow: 0, flexShrink: 0, flexBasis: 'auto' } }
  }
  const frameOf = (index: number): ViewStyle => {
    if (over && index === end) return overFrame
    const styles = Object.values(arrangements).map(arrangement => place(index, arrangement))
    const keys = [...new Set(styles.flatMap(style => Object.keys(style)))] as (keyof ViewStyle)[]
    return Object.fromEntries(keys.map(key => [key, across(arrangement => place(index, arrangement)[key], unitless.has(key))]))
  }
  function pane(index: number, shown = true) {
    const modal = !web && dialog && index === end
    const sheet = modal || over && index === end ? 'flex' : web && lastLeaf && index === end ? at('lg', 'flex', 'none') : 'none'
    const shownAsSheet = modal || web && dialog && index === end
    const level = levels[index]!
    const served = initialDocuments?.[level.documentPath]
    const pending = pendingDocument?.path === level.documentPath ? pendingDocument.preview : undefined
    const earlier = served === undefined && level.id !== 'booking-details' ? store.held(level.documentPath) : undefined
    const firsts = Object.values(arrangements).map(({ inline }) => inline[0] === index)
    const inside: ViewStyle = { flexGrow: 1, flexShrink: 1, flexBasis: 0, ...modal && sheetHead?.fit_sheet && { flexGrow: 0, flexBasis: 'auto' } }
    const content = <Pane key={keyOf(level)} level={level} fromList={index > 0 && arrival.current!.from.includes(levels[index - 1]!.path)} mode={modes[index]!} leaf={isLeafLevel(levels, index)} sheet={sheet} dialog={!modal && shownAsSheet} aside={!shownAsSheet && Boolean(level.aside)}
      frame={native ? inside : frameOf(index)} addressed={index === end} foreground={index === foreground}
      interactive={!hidden && shown && (dialog ? index === arrangement.sheet : arrangement.inline.includes(index))}
      backShown={modal || level.over !== undefined || (firsts[1] && firsts[2]) ? 'flex' : at('lg', 'flex', at('wide', firsts[1] ? 'flex' : 'none', firsts[2] ? 'flex' : 'none'))}
      up={upOf(index)} exit={exitOf(index)}
      besideEditor={levels[index - 1]?.pane === 'editor'} head={headFor(level)} host={host} url={url} route={index < end ? backdrop ?? url : url} ink={ink} labels={labels} colorScheme={colorScheme}
      initialDocument={served ?? earlier ?? pending} served={served !== undefined}
      revalidate={served === undefined && (earlier !== undefined || pending !== undefined)} arrivingDocument={arrivingDocument} titled={titled} parents={levels.slice(0, index)} store={store} openSearch={openSearch} />
    if (!native) return content
    const hiddenStep = native.coveredSheet && index === end && (modal || native.overOpener)
    // A mounted opener keeps its viewport, so a wide side panel does not make the calendar request a different range.
    const inlineStyle: ViewStyle = native.overOpener && index === end ? {
      position: 'absolute', top: native.top + native.before, right: 0, bottom: foot.inset, width: ASIDE, borderLeftWidth: 1,
    } : frameOf(index)
    const sheetStyle: ViewStyle = { position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 10, overflow: 'hidden',
      ...over ? overPlace(at) : { ...sheetSize, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
      paddingBottom: foot.inset, paddingTop: over ? native.top : 0,
    }
    const underSheet = Boolean(nativeSheet && !modal)
    return <NativePane key={keyOf(level)} shown={shown} coveredStep={hiddenStep} underSheet={underSheet} sheet={modal} title={sheetHead?.title}
      style={{ minWidth: 0, minHeight: 0, backgroundColor: ink.background, borderColor: ink.border, ...(modal ? sheetStyle : inlineStyle) }}>
      {content}
    </NativePane>
  }
  const [failure, setFailure] = useState('')
  const leave = useCallback((to: string | null) => { if (to) host.dismiss(to).catch((cause: unknown) => setFailure(say(cause))) }, [host, say])
  const overlays = <>
    {failure ? <Text accessibilityRole="alert" style={{ position: 'absolute', top: native?.top ?? 0, left: 0, right: 0, zIndex: 11, padding: 12, color: ink.accent, backgroundColor: ink.background }}>{failure}</Text> : null}
  </>
  // Keep a native pane's state after it first appears. Activity pauses its effects while the width hides it.
  const retained = useRef<ReadonlySet<string>>(new Set())
  const mounted = new Set<string>()
  const panes = levels.map((level, index) => {
    if (!native) return pane(index)
    if (level.id === 'booking-details' && level.beside && !arrangement.inline.includes(index)) return null
    const key = keyOf(level)
    const shown = index === end || !native.overOpener && arrangement.inline.includes(index)
    if (!shown && (!retained.current.has(key) || native.overOpener && Platform.OS !== 'ios')) return null
    mounted.add(key)
    return pane(index, shown)
  })
  useLayoutEffect(() => { retained.current = mounted }, [mounted])

  const exit = lastLeaf ? exitOf(end) : null
  const explicitOverlay = last?.sheet || last?.aside
  const step = stepOf(sheetHead, exit)
  const sheetStep = explicitOverlay || (dialog && formCloses(last, sheetHead, lastLeaf)) ? step : null
  const hardwareBack = native && !hidden
    ? sheetStep ?? last?.over ?? (explicitOverlay || dialog || native.initial ? step ?? exit : null)
    : null
  useEffect(() => {
    // A linked conversation or sheet can name a return address different from the preceding visit.
    if (Platform.OS !== 'android' || !hardwareBack) return
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      leave(hardwareBack)
      return true
    })
    return () => subscription.remove()
  }, [hardwareBack, leave])
  // A sheet on the web makes the panes under it and the bar inert while it is one, as a modal dialog does.
  useEffect(() => {
    if (!web || !dialog) return
    const under = [...document.querySelectorAll('[data-shell-pane], [data-shell="nav"]')].filter(element => element.id !== `dashboard-panel-${levels[end]!.id}`)
    for (const element of under) element.setAttribute('inert', '')
    return () => { for (const element of under) element.removeAttribute('inert') }
  }, [web, dialog, levels, end])
  return <LinkOrigin.Provider value={host.apiBaseUrl}><View style={{ flex: 1, minHeight: 0, flexDirection: at('lg', 'column', 'row'),
    ...native && { paddingTop: native.top + native.before, paddingBottom: foot.inset + foot.bar } }}>
    {Title && !covered ? <Title title={dashboardTabTitle(activeHead?.title, scope)} /> : null}
    {panes}
    {web && lastLeaf ? <View style={{ position: 'fixed' as 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 9, display: over ? 'flex' : at('lg', 'flex', 'none') }}>
      <Backdrop onPress={() => leave(exit)} color={sheetHead?.compact_sheet ? 'transparent' : ink.scrim} />
    </View> : null}
    {nativeSheet ? <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 9 }}>
      <Backdrop onPress={() => leave(exit)} color={sheetHead?.compact_sheet ? 'transparent' : ink.scrim} />
    </View> : null}
    {overlays}
  </View></LinkOrigin.Provider>
})
