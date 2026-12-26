import { dashboardFrameCommit, dashboardFrameId, finishDashboardFrame } from '../../../../shared/dashboard-frame'
import { dashboardTabs } from '../../../../shared/dashboard-web-nav'
import React, { memo, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Unreachable, useMessage } from '../catalog/ink'
import { ActivityIndicator, Platform, Pressable, useColorScheme, View } from 'react-native'
import { Text } from '../Typography'
import { DASHBOARD_READ_AHEAD_LIMIT, dashboardPresentation } from '../../../../shared/dashboard-presentation'
import { CONVERSATION_LEVEL_ID, dashboardAutoOpens, resolveDashboardLevels, resolveDashboardRoute, shownLevels, type DashboardLevel } from '../../../../shared/dashboard-route'
import { Dashboard } from '../Dashboard'
import { DialogsHidden, useDialogOpen } from '../Dialog'
import { KeyboardSpace } from '../KeyboardSpace'
import { preloadScreen } from '../screens'
import { FailureCard } from '../FailureCard'
import { Offline, OfflineBanner } from '../Offline'
import { settleRouteDraft, type DashboardHost, type ShellProps } from '../host'
import { CircleAlert, X } from '../Glyphs'
import { CloseLabel, LinkOrigin } from '../catalog/link'
import { ShellNav } from './Nav'
import { data, useAt, useBreakpoints, widthNow } from './breakpoints'
import { Panes } from './Panes'
import { changeDocuments, createDocuments, DashboardDocuments, subscribeChanges } from './documents'
import { affectedDocument, type DocumentChange } from '../../../../shared/dashboard-document-change'
import { inkOf, useWorkspaceInk } from '../ink'
import { EmptyDateLabel } from '../FormControls'

// Keep the save scope through the return visit, including across native shells that share a store.
const nightEditorSaves = new WeakMap<ReturnType<typeof createDocuments>, DocumentChange>()

const readAheadRoutes = (value: unknown) => {
  if (typeof value !== 'object' || value === null) return []
  const { screen, read_ahead } = value as { screen?: { read_ahead?: unknown }; read_ahead?: unknown }
  const routes = screen?.read_ahead ?? read_ahead
  return Array.isArray(routes) ? routes.filter((route): route is string => typeof route === 'string').slice(0, DASHBOARD_READ_AHEAD_LIMIT) : []
}
/** The row a layout or catalog document opens beside it on a wide screen. */
const autoOpen = (value: unknown) => {
  if (typeof value !== 'object' || value === null) return undefined
  const { screen, auto_open, create_open } = value as { screen?: { auto_open?: unknown }; auto_open?: unknown; create_open?: unknown }
  const opens = create_open ? undefined : screen?.auto_open ?? auto_open
  return typeof opens === 'string' ? opens : undefined
}
/** The row `level` opens beside it at `address`, as its pane does (Panes): a third pane waits below `wide` when its row was opened from the list beside it. */
const opensNext = (level: DashboardLevel, value: unknown, address: string, fromList: boolean) => {
  const to = widthNow('lg') && dashboardAutoOpens(level, address) ? autoOpen(value) : undefined
  const beside = to && to.split('?')[0] !== level.path ? resolveDashboardLevels(to).at(-1) : undefined
  return to && beside && (!beside.thirdPane || !fromList || widthNow('wide')) ? { to, level: beside } : undefined
}

/** The panes above the keyboard, whose own dialogs hold it while they are open. The tab bar and the shell's notices stay under it. */
function PaneSpace({ children, covered }: { children: React.ReactNode; covered?: boolean }) {
  const dialog = useDialogOpen()
  return <KeyboardSpace idle={covered || dialog}>{children}</KeyboardSpace>
}

/**
 * The dashboard around every screen, on the web and in the apps: the workspace's tabs (a top bar from the tablet width, a bottom bar below it), the
 * URL's panes, the Menu beside them, search, and what the shell has to say about the session. Everything it draws comes from the server's workspace
 * description and the documents the panes read. It draws again only for props of its own: the router and the session refreshing above it do not
 * redraw it.
 */
export const DashboardShell = memo(function DashboardShell({ host, url, levels, workspace, words, personal, covered, scopeKnown, account, unread, todayWork, impersonating, failure, alert, colorScheme, initialDocuments, native }: ShellProps & {
  native?: { top: number; bottom: number; initial: boolean; opener: boolean; coveredByStep: boolean }
}) {
  useLayoutEffect(finishDashboardFrame, [])
  const at = useAt()
  const systemScheme = useColorScheme()
  const scheme = (colorScheme ?? systemScheme) === 'dark' ? 'dark' : 'light'
  // Before its workspace is described the page keeps the colours the Worker wrote.
  useWorkspaceInk(workspace?.presentation)
  const ink = inkOf(workspace?.presentation ?? dashboardPresentation, scheme)
  const web = Platform.OS === 'web'
  const [searchOpen, setSearchOpen] = useState(false)
  // Whether the device reaches the internet, as the host last said; nothing offline is drawn until it has said.
  const [online, setOnline] = useState<boolean>()
  useEffect(() => host.connectivity?.subscribe(setOnline), [host])
  const offline = online === false
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState('')
  const [navigationError, setNavigationError] = useState('')
  useEffect(() => { if (!covered) settleRouteDraft(url) }, [url, covered])
  const path = url.split('?')[0]!
  const chrome = workspace?.chrome
  const failureWords = useMemo(() => ({ unreachable: chrome?.unreachable_label ?? words.unreachable, write: chrome?.write_failure_label ?? words.write_failed,
    read: chrome?.page_failure_label ?? words.failed, retry: chrome?.retry_label ?? words.retry, report: host.reportError }), [chrome, words, host.reportError])
  const say = useMessage(failureWords)
  const hideContent = offline && Boolean(chrome)
  // The tabs' documents, read ahead so opening a tab draws its content at once.
  const latestHost = useRef(host)
  latestHost.current = host
  const documents = useRef<ReturnType<typeof createDocuments>>(undefined)
  documents.current ??= createDocuments(() => latestHost.current.request, () => latestHost.current.reportError)
  const store = useContext(DashboardDocuments) ?? documents.current
  useEffect(() => store.connect(), [store])
  const seeds = useRef({ source: initialDocuments, documents: initialDocuments })
  if (seeds.current.source !== initialDocuments) seeds.current = { source: initialDocuments, documents: initialDocuments }
  const preparedNight = useRef<{ path: string; generation: number; preview: unknown; shown?: true }>(undefined)
  const { lg, wide } = useBreakpoints()
  const arrangement = useMemo(() => shownLevels(levels, lg, wide), [levels, lg, wide])
  const leaf = levels.at(-1)
  const overOpener = Boolean(native?.opener && (arrangement.sheet >= 0 || leaf?.aside))
  const coveredSheet = native?.coveredByStep === true
  const foreground = arrangement.sheet >= 0 ? arrangement.sheet : arrangement.inline.at(-1) ?? -1
  const foregroundDocument = levels[foreground]?.documentPath
  const destinationDocument = leaf?.documentPath
  useLayoutEffect(() => { store.finishNavigation(destinationDocument, foregroundDocument) }, [store, url, destinationDocument, foregroundDocument])
  useLayoutEffect(() => {
    if (covered) return
    const save = nightEditorSaves.get(store)
    if (save && !(leaf?.id === 'stay-nights' && destinationDocument && affectedDocument(save, destinationDocument))) nightEditorSaves.delete(store)
  }, [store, url, leaf?.id, destinationDocument, covered])
  const shown = useRef(levels)
  shown.current = levels
  // A navigation reads its foreground document while the router commits the new pane.
  // A conversation read ahead opens with its reservation, its own for good, so nothing moves under the reader's next click. A list's first row can change:
  // only the list's fresh read says which one opens (Panes).
  const open = useCallback(async (chosen: Parameters<DashboardHost['openRoute']>[0]) => {
    const chain = chosen.presentation === 'page' ? resolveDashboardLevels(chosen.to) : []
    const isShown = (path?: string) => shown.current.some(pane => pane.path === path)
    const chosenLevel = chain.at(-1)
    const beside = chosenLevel?.autoOpenOnce && !chosen.draft && !chosen.replace && !isShown(chosenLevel.path)
      ? opensNext(chosenLevel, store.held(chosenLevel.documentPath), chosen.to, isShown(chain.at(-2)?.path)) : undefined
    const action = beside ? { ...chosen, to: beside.to } : chosen
    const level = beside?.level ?? chosenLevel
    // Below the pane breakpoint, a paired reservation address opens the conversation in the foreground.
    const thread = chain.at(-2)
    const sameWorkspace = level?.org === shown.current.at(-1)?.org
    const openingThread = sameWorkspace && web && level?.beside && level.thirdPane && thread?.id === CONVERSATION_LEVEL_ID &&
      !widthNow('lg') && !isShown(thread.path) && store.held(thread.documentPath) === undefined ? thread : undefined
    const startsRead = web && level && level.documentPath !== shown.current.at(-1)?.documentPath &&
      (level.id === 'booking-details' || level.id === 'stay-nights' || level.id === 'stay-night-setting' || level.pane === 'editor' && level.id === 'product' || level.id === 'today' || level.id === 'organization-messages' ||
      (level.id === 'org-calendar' && new URL(action.to, host.apiBaseUrl).searchParams.has('product_id')))
    const cancelRead = store.open(sameWorkspace ? (openingThread ?? level)?.documentPath : undefined, Boolean(openingThread || startsRead))
    if (web && level?.id === 'product-agreement-template') {
      void preloadScreen(level.screen, undefined, level.id).catch(error => host.reportError(error, 'Dashboard screen'))
    }
    await host.openRoute(cancelRead ? { ...action, onCancelled() { cancelRead(); action.onCancelled?.() } } : action)
  }, [host, store, web])
  const paneHost = useMemo<DashboardHost>(() => ({ ...host, async openRoute(action) {
    const level = web && action.presentation === 'page' ? resolveDashboardRoute(action.to) : undefined
    if (level && (level.id === 'stay-nights' || level.id === 'stay-night-setting') && store.held(level.documentPath) === undefined) {
      const path = level.documentPath
      preparedNight.current = { path, generation: store.generation(path), preview: action.pendingDocument }
      void preloadScreen(level.screen).catch(error => host.reportError(error, 'Dashboard screen'))
    }
    await open(action)
  }, changed(scope) {
    if (scope?.kind === 'stay-nights' && shown.current.at(-1)?.id === 'stay-night-setting') nightEditorSaves.set(store, scope)
    if (scope) changeDocuments(scope)
    host.changed?.(scope)
  } }), [host, open, store, web])
  // A flow that creates an organization has no tabs.
  const tabs = useMemo(() => dashboardTabs(workspace, levels, scopeKnown), [workspace, levels, scopeKnown])
  const active = levels.at(-1)?.tab
  const menu = tabs.find(section => section.id === 'menu')
  // Each tab's document, read ahead after the first paint, again when the reader leaves a tab (the one left is then read too), and when the reader points at the tab, so opening it draws its content at once.
  const tabDocuments = useMemo(() => new Map(tabs
    .map(section => [section.to, resolveDashboardLevels(section.to).at(-1)] as const)
    .filter((entry): entry is readonly [string, DashboardLevel] => Boolean(entry[1]))), [tabs])
  // A tab's screen draws once, hidden, after its document is read ahead, so the first click on it pays no first-use cost: the browser's style rules,
  // the document's schema and the screen's code are ready.
  // On a cold All Homes load, keep other tabs' reads and code warm without rendering their hidden trees beside the interactive grid.
  const openingCalendar = () => web && document.getElementById(dashboardFrameId)?.hasAttribute('data-calendar-frame')
  const drawnAhead = useRef(new Set<string>())
  const shownPaths = useRef(new Set<string>())
  for (const level of levels) shownPaths.current.add(level.documentPath)
  // The tab on screen was read with the page or by its panes, and its screen is drawn: reading or drawing it ahead again repeats that work.
  const activeTab = useRef(active)
  activeTab.current = active
  const warmup = useRef(0)
  const [drawingAhead, setDrawingAhead] = useState<readonly { level: DashboardLevel; document: unknown }[]>([])
  const aheadHost = useMemo<DashboardHost>(() => ({
    ...host, titled: undefined, loaded: undefined, closed: undefined, changed: undefined,
    openRoute: () => Promise.reject(new Error('A screen drawn ahead of its tab does not navigate')),
    dismiss: () => Promise.reject(new Error('A screen drawn ahead of its tab does not navigate')),
  }), [host])
  useEffect(() => {
    if (!drawingAhead.length) return
    for (const { level } of drawingAhead) drawnAhead.current.add(level.documentPath)
    const timer = setTimeout(() => setDrawingAhead([]), 0)
    return () => clearTimeout(timer)
  }, [drawingAhead])
  const [, setInvalidated] = useState(0)
  useEffect(() => subscribeChanges(scope => {
    const documents = seeds.current.documents
    if (documents) seeds.current.documents = Object.fromEntries(Object.entries(documents).filter(([path]) => !affectedDocument(scope, path)))
    for (const path of shownPaths.current) if (affectedDocument(scope, path)) shownPaths.current.delete(path)
    for (const path of drawnAhead.current) if (affectedDocument(scope, path)) drawnAhead.current.delete(path)
    setDrawingAhead(current => current.filter(({ level }) => !affectedDocument(scope, level.documentPath)))
    setInvalidated(current => current + 1)
  }), [store])
  const seeded = seeds.current.documents
  useEffect(() => { if (seeded) store.seed(seeded) }, [seeded, store])
  const prepared = preparedNight.current
  const pending = prepared && prepared.path === levels.at(-1)?.documentPath && prepared.generation === store.generation(prepared.path) ? prepared : undefined
  if (pending) pending.shown = true
  else if (prepared?.shown) preparedNight.current = undefined
  // Beside an empty pane a wide screen opens the row a document names (Panes), and that row the one its own document names (a conversation, then
  // its reservation), so each of those documents is read ahead with it. The width is read as the reading starts.
  /** Reads ahead the rows a document opens beside it, as many as Panes follows; one the page already drew is not read again. */
  const follow = async (level: DashboardLevel, value: unknown, address: string, signal: AbortSignal, firstPaint = false) => {
    for (let hop = 0; hop < 3 && !signal.aborted; hop++) {
      const next = opensNext(level, value, address, true)
      if (!next) return
      level = next.level
      address = next.to
      const served = firstPaint ? seeds.current.documents?.[level.documentPath] : undefined
      value = served ?? await store.prefetch(level.documentPath, signal)
    }
  }
  // A page's documents open what they name beside them as the page arrives: a conversation's reservation is its own request, not part of the
  // page's, and goes out with the page's first draw rather than after the conversation has drawn.
  useEffect(() => {
    const controller = new AbortController()
    const deepest = levels.at(-1)
    const served = deepest && seeded?.[deepest.documentPath]
    if (deepest && served !== undefined) void follow(deepest, served, url, controller.signal, true).catch(error => {
      if (!controller.signal.aborted) host.reportError(error, 'Dashboard background refresh')
    })
    return () => controller.abort()
  }, [store, url, seeded])
  // A tab's code downloads beside its document, so it draws on the click without waiting for either; it is drawn ahead once both are here.
  const readAhead = async (level: DashboardLevel, draw: boolean, signal: AbortSignal) => {
    const mark = store.generation(level.documentPath)
    const activity = warmup.current
    const [value] = await Promise.all([
      store.prefetch(level.documentPath, signal).then(async value => {
        if (level.screen === 'business_calendar' && value !== undefined) await preloadScreen(level.screen, value)
        return value
      }),
      preloadScreen(level.screen, undefined, level.id),
    ])
    if (!draw || signal.aborted || activity !== warmup.current || store.generation(level.documentPath) !== mark) return
    if (web && !openingCalendar() && value !== undefined && !drawnAhead.current.has(level.documentPath) && !shownPaths.current.has(level.documentPath)) {
      startTransition(() => setDrawingAhead(drawing => activity === warmup.current && store.generation(level.documentPath) === mark &&
        !drawing.some(entry => entry.level.documentPath === level.documentPath) ? [...drawing, { level, document: value }] : drawing))
    }
    if (!openingCalendar()) await follow(level, value, level.path, signal)
  }
  const readAheadError = (error: unknown) => host.reportError(error, 'Dashboard background refresh')
  const tabReads = useRef<AbortController>(undefined)
  const intent = (to: string, draw = false) => {
    const level = tabDocuments.get(to)
    const signal = tabReads.current?.signal
    if (!openingCalendar() && level && signal && !signal.aborted && level.tab !== activeTab.current) {
      void readAhead(level, draw || !web, signal).catch(error => { if (!signal.aborted) readAheadError(error) })
    }
  }
  useEffect(() => {
    if (!destinationDocument || !foregroundDocument || covered || offline || failure) return
    const controller = new AbortController()
    const sources = new Set([foregroundDocument, destinationDocument])
    if (web && lg) {
      for (const index of arrangement.inline) sources.add(levels[index]!.documentPath)
    }
    const scheduled = new Map<string, string>()
    const queued = new Map<string, string[]>()
    let frame = 0
    let idle = 0
    let reading = false
    const ahead = async () => {
      idle = 0
      reading = true
      const current = levels.at(-1)
      const targets = new Set(sources)
      while (queued.size && !controller.signal.aborted) {
        // A paired address opens the conversation and its reservation. Keep the same document budget per source.
        const destinations = [...queued.values()].flatMap(routes => routes.flatMap(to => {
          if (!to.startsWith('/dashboard/')) return []
          const chain = resolveDashboardLevels(to)
          const leaf = chain.at(-1)
          return chain.slice(leaf?.beside && leaf.thirdPane ? -2 : -1)
        }).slice(0, DASHBOARD_READ_AHEAD_LIMIT))
        queued.clear()
        for (const level of destinations) {
          if (controller.signal.aborted) return
          if (level.org !== current?.org || targets.has(level.documentPath)) continue
          if (current?.id === 'stay-nights' && level.id === 'stay-night-setting') {
            const save = nightEditorSaves.get(store)
            if (save && affectedDocument(save, current.documentPath) && affectedDocument(save, level.documentPath)) continue
          }
          targets.add(level.documentPath)
          try { await readAhead(level, false, controller.signal) } catch (error) {
            if (!controller.signal.aborted) readAheadError(error)
          }
        }
      }
      reading = false
    }
    const schedule = (path: string, value: unknown) => {
      if (!sources.has(path)) return
      const routes = readAheadRoutes(value)
      const signature = routes.join('\n')
      if ((scheduled.get(path) ?? '') === signature) return
      scheduled.set(path, signature)
      queued.set(path, routes)
      if (frame || idle || reading) return
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = 0
          if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(() => { void ahead() })
          else void ahead()
        })
      })
    }
    const unwatch = store.watch(schedule)
    for (const path of sources) schedule(path, store.drawn(path))
    return () => {
      unwatch()
      controller.abort()
      cancelAnimationFrame(frame)
      if (idle && typeof cancelIdleCallback === 'function') cancelIdleCallback(idle)
    }
  }, [store, url, destinationDocument, foregroundDocument, arrangement, lg, covered, offline, failure])
  useEffect(() => {
    if (!tabDocuments.size || covered || offline || failure) return
    const controller = new AbortController()
    tabReads.current = controller
    const ahead = (draw = false) => { if (levels.length === 1) for (const to of tabDocuments.keys()) intent(to, draw) }
    const focus = (event: FocusEvent) => {
      const link = event.target
      if (link instanceof HTMLAnchorElement && link.closest('[data-shell="nav"]')) {
        intent(link.pathname + link.search)
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let idle: number | undefined
    const schedule = () => {
      warmup.current++
      setDrawingAhead(drawing => drawing.length ? [] : drawing)
      clearTimeout(timer)
      if (idle !== undefined) cancelIdleCallback(idle)
      if (openingCalendar()) return
      // An idle callback may run between frames of navigation. Let foreground input settle
      // before laying out hidden screens or reading the rows they would open.
      timer = setTimeout(() => {
        if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(() => ahead(true))
        else ahead(true)
      }, 1000)
    }
    if (web) {
      window.addEventListener('focusin', focus)
      window.addEventListener('pointerdown', schedule, true)
      window.addEventListener('keydown', schedule, true)
      if (openingCalendar()) window.addEventListener(dashboardFrameCommit, schedule, { once: true })
    }
    if (web && !openingCalendar()) ahead()
    schedule()
    return () => {
      controller.abort()
      warmup.current++
      clearTimeout(timer)
      if (idle !== undefined) cancelIdleCallback(idle)
      if (web) {
        window.removeEventListener('focusin', focus)
        window.removeEventListener('pointerdown', schedule, true)
        window.removeEventListener('keydown', schedule, true)
        window.removeEventListener(dashboardFrameCommit, schedule)
      }
    }
  }, [tabDocuments, store, active, levels.length, covered, offline, failure])
  const go = (to: string) => { open({ to, presentation: 'page' }).then(() => setNavigationError(''), (cause: unknown) => setNavigationError(say(cause))) }
  // Search reads the Menu of the workspace the reader is in; account screens are the personal one, even inside a business's shell.
  const searchDocument = chrome && (personal || path.startsWith('/dashboard/account') || !menu) ? chrome.account_menu : menu?.document.endpoint
  const searchHost = useMemo<DashboardHost>(() => ({ ...host, closed: () => setSearchOpen(false) }), [host])
  const openSearch = useCallback(() => setSearchOpen(true), [])
  const blocked = Boolean(failure)
  useEffect(() => {
    if (!web) return
    const toggle = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey) || blocked) return
      event.preventDefault()
      setSearchOpen(open => !open)
    }
    window.addEventListener('keydown', toggle)
    return () => window.removeEventListener('keydown', toggle)
  }, [web, blocked])

  if (failure) return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, backgroundColor: ink.background }}>
    <FailureCard failure={failure} ink={ink} origin={host.apiBaseUrl} testID="dashboard-context-error" />
  </View>

  // One bar for every width: the page's CSS sets it under the panes below the tablet width on the web; the apps draw it where their width has it.
  // Before its workspace is described the bar is its frame alone; website setup and choosing a business have none to describe, so no bar.
  const navFirst = web || at('md', !tabs.length, true)
  const navHeight = navFirst ? 72 : workspace?.navigation.height ?? 72
  const nav = overOpener ? null : workspace ? <ShellNav workspace={workspace} tabs={tabs} active={active} unread={unread} todayWork={todayWork} ink={ink} account={account} origin={host.apiBaseUrl} go={go} intent={intent} />
    : levels.some(level => level.org === null && level.tabs === false) ? null : <View testID="dashboard-nav" style={{ height: navHeight, borderBottomWidth: 1, borderBottomColor: ink.border, backgroundColor: ink.background }} />
  const sheet = arrangement.sheet >= 0 && !coveredSheet
  const panes = native && {
    top: native.top, bottom: native.bottom, initial: native.initial,
    before: navFirst && (nav || overOpener) ? navHeight : 0, after: !navFirst && nav ? navHeight : 0,
    overOpener, coveredSheet,
  }

  return <LinkOrigin.Provider value={host.apiBaseUrl}><CloseLabel.Provider value={chrome?.close_label}><Unreachable.Provider value={failureWords}><EmptyDateLabel.Provider value={chrome?.empty_date_label}><DialogsHidden.Provider value={hideContent || Boolean(covered)}><View {...data({ shell: 'root' })} style={{ flex: 1, minHeight: 0, backgroundColor: overOpener && !hideContent ? 'transparent' : ink.background }}>
    {offline && chrome ? <OfflineBanner status={chrome.offline.status} ink={ink} /> : null}
    {!native && navFirst ? nav : null}
    {navigationError ? <Text accessibilityRole="alert" style={{ color: ink.accent, padding: 12 }}>{navigationError}</Text> : null}
    {hideContent && chrome ? <Offline {...chrome.offline} ink={ink} retryLabel={chrome.retry_label} /> : null}
    {/* Keep open screens and their refresh subscriptions alive while the offline state covers their content. */}
    {/* The panes stack over the bar, so a leaf's sheet covers the bottom tab bar as a dialog does; the shell's own notices stack over both. */}
    <View style={{ flex: 1, minHeight: 0, zIndex: 1, display: hideContent ? 'none' : 'flex' }}>
      <PaneSpace covered={covered}>{levels.length ? <Panes native={panes} host={paneHost} url={url} levels={levels} arrangement={arrangement} foreground={foreground} ink={ink} labels={chrome} colorScheme={scheme} initialDocuments={seeded} pendingDocument={pending} store={store}
        arrivingDocument={store.arriving} covered={covered} menuTo={menu?.to} organizationName={workspace?.organization_name} openSearch={openSearch} /> : <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      </View>}</PaneSpace>
    </View>
    {native && nav ? <View accessibilityElementsHidden={sheet} importantForAccessibility={sheet ? 'no-hide-descendants' : 'auto'} style={{ position: 'absolute', left: 0, right: 0, zIndex: sheet ? 0 : 2,
      ...(navFirst ? { top: native.top } : { bottom: native.bottom }) }}>{nav}</View> : navFirst ? null : nav}

    {impersonating && chrome ? <View pointerEvents="box-none" style={{ position: 'absolute', zIndex: 2, left: 0, right: 0, bottom: 0, alignItems: 'center', paddingHorizontal: at('sm', 16, 0) }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 12, maxWidth: '100%', paddingHorizontal: 24, paddingVertical: 16,
        borderTopLeftRadius: 16, borderTopRightRadius: 16, borderWidth: 1, borderBottomWidth: 0, borderColor: ink.accent, backgroundColor: ink.background }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: ink.accent }} />
        <Text numberOfLines={1} style={{ color: ink.text, fontSize: 14, fontWeight: '600', flexShrink: 1 }}>{chrome.impersonating_label.replace('{name}', impersonating)}</Text>
        {stopError ? <Text accessibilityRole="alert" style={{ color: ink.accent, fontSize: 12 }}>{stopError}</Text> : null}
        <Pressable accessibilityRole="button" disabled={stopping} onPress={() => {
          setStopping(true)
          setStopError('')
          host.account!.stopImpersonating().catch((cause: unknown) => setStopError(say(cause, 'write'))).finally(() => setStopping(false))
        }} style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, backgroundColor: ink.card, borderWidth: 1, borderColor: ink.border }}>
          {stopping ? <ActivityIndicator size="small" /> : null}
          <Text style={{ color: ink.text, fontSize: 12, fontWeight: '600' }}>{chrome.stop_impersonating_label}</Text></Pressable>
      </View>
    </View> : null}

    {alert && chrome ? <View pointerEvents="box-none" style={{ position: 'absolute', zIndex: 2, left: 16, right: 16, top: 16, alignItems: 'center' }}>
      <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, width: '100%', maxWidth: 448, padding: 16, borderRadius: 12, backgroundColor: ink.card, borderWidth: 1, borderColor: ink.accent }}>
        <CircleAlert size={18} color={ink.accent} />
        <Text style={{ flex: 1, color: ink.text, fontSize: 14 }}>{alert.message}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={chrome.close_label} onPress={alert.dismiss}><X size={18} color={ink.text} /></Pressable>
      </View>
    </View> : null}


    {searchOpen && searchDocument ? <Dashboard screen="search" documentPath={searchDocument} host={searchHost} route={url} colorScheme={scheme} /> : null}
    {/* Laid out at the page's size but invisible and out of reach, so a screen that sizes itself to its frame draws all of itself. */}
    {drawingAhead.length ? <View aria-hidden pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0, zIndex: -1 }}>
      {drawingAhead.map(({ level, document }) => <Dashboard key={level.documentPath} screen={level.screen} documentPath={level.documentPath} host={aheadHost}
        initialDocument={document} colorScheme={scheme} />)}
    </View> : null}
  </View></DialogsHidden.Provider></EmptyDateLabel.Provider></Unreachable.Provider></CloseLabel.Provider></LinkOrigin.Provider>
})
