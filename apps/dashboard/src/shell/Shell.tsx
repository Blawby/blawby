import { dashboardFrameCommit, dashboardFrameId, finishDashboardFrame } from '../../../../shared/dashboard-frame'
import { dashboardTabs } from '../../../../shared/dashboard-web-nav'
import React, { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Unreachable, useMessage } from '../catalog/ink'
import { ActivityIndicator, Platform, Pressable, useColorScheme, View } from 'react-native'
import { Text } from '../Typography'
import { DASHBOARD_READ_AHEAD_LIMIT, dashboardPresentation, readAheadRoutes } from '../../../../shared/dashboard-presentation'
import { besideTarget, CONVERSATION_LEVEL_ID, dashboardAutoOpens, resolveDashboardLevels, resolveDashboardRoute, shownLevels, type DashboardLevel } from '../../../../shared/dashboard-route'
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
import { createDocuments, DashboardDocuments, subscribeChanges } from './documents'
import { affectedDocument } from '../../../../shared/dashboard-document-change'
import { inkOf, useWorkspaceInk } from '../ink'
import { EmptyDateLabel } from '../FormControls'

/** The row a layout or catalog document opens beside it on a wide screen. */
const autoOpen = (value: unknown) => {
  if (typeof value !== 'object' || value === null) return undefined
  const { screen, auto_open, create_open } = value as { screen?: { auto_open?: unknown }; auto_open?: unknown; create_open?: unknown }
  const opens = create_open ? undefined : screen?.auto_open ?? auto_open
  return typeof opens === 'string' ? opens : undefined
}
/** The row `level` opens beside it at `address`, as its pane does (Panes, `besideTarget`). */
const opensNext = (level: DashboardLevel, value: unknown, address: string, fromList: boolean) => {
  const opens = widthNow('lg') && dashboardAutoOpens(level, address) ? autoOpen(value) : undefined
  const to = opens && besideTarget(level, opens, widthNow('wide'), fromList)
  const beside = to && to.split('?')[0] !== level.path ? resolveDashboardLevels(to).at(-1) : undefined
  return to && beside ? { to, level: beside } : undefined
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
  // Returning to a retained native screen starts a new visit even when its URL is unchanged.
  useLayoutEffect(() => {
    if (!covered) store.finishNavigation(destinationDocument, foregroundDocument)
  }, [store, url, destinationDocument, foregroundDocument, covered])
  const shown = useRef(levels)
  shown.current = levels
  const pauseReadAhead = useRef<(destination?: string) => void>(undefined)
  const idleAfter = useRef(0)
  // A navigation reads its foreground document while the router commits the new pane.
  // A list's fresh read determines which row opens beside it.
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
    const current = shown.current.at(-1)
    const sameWorkspace = level?.org === current?.org
    const opensReservation = level?.id === 'booking-details' && (!level.beside || widthNow('lg'))
    const openingThread = sameWorkspace && web && level?.beside && level.thirdPane && thread?.id === CONVERSATION_LEVEL_ID &&
      !widthNow('lg') && !isShown(thread.path) && store.held(thread.documentPath) === undefined ? thread : undefined
    const openingLayout = (level?.id === 'today' || level?.id === 'organization-messages') && level.documentPath !== current?.documentPath
    const startsRead = web && level && level.documentPath !== current?.documentPath &&
      (level.id === 'stay-nights' || level.id === 'stay-night-setting' || level.pane === 'editor' && level.id === 'product' || openingLayout ||
      (level.id === 'org-calendar' && new URL(action.to, host.apiBaseUrl).searchParams.has('product_id')))
    const openingDocument = sameWorkspace ? (openingThread ?? level)?.documentPath : undefined
    pauseReadAhead.current?.(openingDocument ?? '')
    // An inbox opens its first row beside it, and a conversation its reservation: the panes this address will draw are read in one request.
    const row = level?.id === 'organization-messages' && !isShown(level.path) ? opensNext(level, store.held(level.documentPath), action.to, false) : undefined
    const opened = resolveDashboardLevels(row?.to ?? action.to)
    const together = web && sameWorkspace && level?.org && action.presentation === 'page' && widthNow('lg') && opened.some(pane => pane.id === CONVERSATION_LEVEL_ID)
      ? [...row ? [level.documentPath] : [], ...shownLevels(opened, true, widthNow('wide')).inline.map(at => opened[at]!).filter(pane => !isShown(pane.path) && !(row && pane.path === level.path)).map(pane => pane.documentPath)] : []
    let cancelRead: (() => void) | undefined
    if (together.length > 1) store.openTogether(level!.org!, together, chosen.replace, opensReservation ? level!.documentPath : undefined)
    else cancelRead = store.open(openingDocument, Boolean(openingThread || startsRead || opensReservation), undefined, opensReservation, chosen.replace)
    if (web && level && (openingLayout || level.id === 'product-agreement-template')) {
      void preloadScreen(level.screen, undefined, level.id).catch(error => host.reportError(error, 'Dashboard screen'))
    }
    await host.openRoute(cancelRead ? { ...action, onCancelled() { cancelRead(); action.onCancelled?.() } } : action)
  }, [host, store, web])
  const paneHost = useMemo<DashboardHost>(() => ({ ...host, request: (...args) => store.foregroundRequest(() => host.request(...args)), async openRoute(action) {
    const level = web && action.presentation === 'page' ? resolveDashboardRoute(action.to) : undefined
    if (level && (level.id === 'stay-nights' || level.id === 'stay-night-setting') && store.held(level.documentPath) === undefined) {
      const path = level.documentPath
      preparedNight.current = { path, generation: store.generation(path), preview: action.pendingDocument }
      void preloadScreen(level.screen).catch(error => host.reportError(error, 'Dashboard screen'))
    }
    await open(action)
  }, changed(scope, returnTo) {
    const change = scope && store.changed(scope, returnTo)
    host.changed?.(change)
  } }), [host, open, store, web])
  // A flow that creates an organization has no tabs.
  const tabs = useMemo(() => dashboardTabs(workspace, levels, scopeKnown), [workspace, levels, scopeKnown])
  const active = levels.at(-1)?.tab
  const menu = tabs.find(section => section.id === 'menu')
  // The reader's intended tab can start its read while the current screen stays open.
  const tabDocuments = useMemo(() => new Map(tabs
    .map(section => [section.to, resolveDashboardLevels(section.to).at(-1)] as const)
    .filter((entry): entry is readonly [string, DashboardLevel] => Boolean(entry[1]))), [tabs])
  // On a cold All Homes load, wait for the calendar frame to commit before reading other tabs.
  const openingCalendar = () => web && document.getElementById(dashboardFrameId)?.hasAttribute('data-calendar-frame')
  const activeTab = useRef(active)
  activeTab.current = active
  const [, setInvalidated] = useState(0)
  useEffect(() => subscribeChanges(scope => {
    const documents = seeds.current.documents
    if (documents) seeds.current.documents = Object.fromEntries(Object.entries(documents).filter(([path]) => !affectedDocument(scope, path)))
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
  /** Reads ahead the rows a document opens beside it. Reservations read when their detail opens. */
  const follow = async (level: DashboardLevel, value: unknown, address: string, signal: AbortSignal, firstPaint = false) => {
    for (let hop = 0; hop < 3 && !signal.aborted; hop++) {
      const next = opensNext(level, value, address, true)
      if (!next) return
      if (next.level.id === 'booking-details') return
      level = next.level
      address = next.to
      value = firstPaint
        ? seeds.current.documents?.[level.documentPath] ?? store.held(level.documentPath) ?? await store.read(level.documentPath, signal)
        : await store.prefetch(level.documentPath, signal)
    }
  }
  // Follow the first paint's documents so their adjacent panes can open with them.
  useEffect(() => {
    const controller = new AbortController()
    const deepest = levels.at(-1)
    const served = deepest && seeded?.[deepest.documentPath]
    if (deepest && served !== undefined) void follow(deepest, served, url, controller.signal, true).catch(error => {
      if (!controller.signal.aborted) host.reportError(error, 'Dashboard background refresh')
    })
    return () => controller.abort()
  }, [store, url, seeded])
  // Download the screen code alongside its document before a visit.
  const readAheadError = (error: unknown) => host.reportError(error, 'Dashboard background refresh')
  const readAhead = async (level: DashboardLevel, followRows: boolean, signal: AbortSignal) => {
    const mark = store.generation(level.documentPath)
    const request = store.prefetch(level.documentPath, signal)
    void preloadScreen(level.screen, undefined, level.id).catch(readAheadError)
    const value = await request
    if (level.screen === 'business_calendar' && value !== undefined) void preloadScreen(level.screen, value).catch(readAheadError)
    if (!followRows || signal.aborted || store.generation(level.documentPath) !== mark) return
    if (!openingCalendar()) await follow(level, value, level.path, signal)
  }
  const prefer = useRef<(level: DashboardLevel) => void>(undefined)
  // The reader is about to choose a tab (pointing at, focusing or pressing it): its read goes first.
  const intent = (to: string) => {
    const level = tabDocuments.get(to)
    if (!openingCalendar() && level && level.tab !== activeTab.current) prefer.current?.(level)
  }
  // Every read ahead of the reader goes through one queue, one request at a time: the tab the reader is about to choose, then once the page is idle
  // and no screen waits for a request, the destinations the shown documents name, then the other tabs but the Menu in their order. Input delays new idle reads;
  // leaving the address cancels unrelated read-ahead.
  useEffect(() => {
    if (!destinationDocument || !foregroundDocument || covered || offline || failure) return
    const visit = new AbortController()
    const current = levels.at(-1)
    const sources = new Set([foregroundDocument])
    if (web && lg) {
      for (const index of arrangement.inline) sources.add(levels[index]!.documentPath)
    }
    // An addressed beside pane loads its own document even while hidden. Its hints start when it shows.
    const shownDocuments = new Set([...sources, destinationDocument])
    const scheduled = new Map<string, string>()
    const hinted: DashboardLevel[] = []
    const preferred: DashboardLevel[] = []
    // The Menu is a list of links, opened seldom: it is read when the reader points at it or presses it.
    const tabsLeft = [...tabDocuments.values()].filter(level => level.tab !== active && level.tab !== 'menu')
    const tabLevels = new Set(tabsLeft)
    const done = new Set<string>()
    let running: { level: DashboardLevel; intended: boolean; controller: AbortController } | undefined
    let ready = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let frame = 0
    let idle = 0
    const unscheduled = () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      if (idle && typeof cancelIdleCallback === 'function') cancelIdleCallback(idle)
      timer = undefined
      frame = idle = 0
    }
    // An idle read is made once a visit; the reader's intended tab is read again once a change has dropped it.
    const take = (list: DashboardLevel[]) => {
      while (list.length) {
        const level = list.shift()!
        if (!shownDocuments.has(level.documentPath) && (list === preferred || !done.has(level.documentPath))) return level
      }
    }
    const pump = () => {
      if (running || visit.signal.aborted || store.busy()) return
      const intended = take(preferred)
      const level = intended ?? (ready && !openingCalendar() ? take(hinted) ?? take(tabsLeft) : undefined)
      if (!level) return
      const controller = new AbortController()
      const reading = { level, intended: Boolean(intended), controller }
      running = reading
      const tab = tabLevels.has(level)
      void readAhead(level, tab && !web, controller.signal).then(() => {
        if (!controller.signal.aborted) done.add(level.documentPath)
      }, error => {
        if (controller.signal.aborted) return
        done.add(level.documentPath)
        readAheadError(error)
      }).finally(() => {
        running = undefined
        if (visit.signal.aborted) return
        if (controller.signal.aborted && !reading.intended) (tab ? tabsLeft : hinted).unshift(level)
        if (ready) whenIdle(0)
        pump()
      })
    }
    // Wait for the page to draw and the main thread to be free. The input delay also applies on the next address.
    const whenIdle = (settle: number) => {
      ready = false
      unscheduled()
      idleAfter.current = Math.max(idleAfter.current, Date.now() + settle)
      timer = setTimeout(() => {
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            frame = 0
            const start = () => { idle = 0; ready = true; pump() }
            if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(start)
            else start()
          })
        })
      }, idleAfter.current - Date.now())
    }
    pauseReadAhead.current = destination => {
      whenIdle(1000)
      if (destination === undefined) return
      preferred.length = 0
      if (running && running.level.documentPath !== destination) running.controller.abort()
    }
    const interacted = () => pauseReadAhead.current?.()
    prefer.current = level => {
      if (running?.level.documentPath === level.documentPath) {
        running.intended = true
        return
      }
      if (!preferred.some(item => item.documentPath === level.documentPath)) preferred.push(level)
      pump()
    }
    const schedule = (path: string, value: unknown) => {
      if (!sources.has(path)) return
      if (leaf?.id === 'stay-nights' && path === leaf.documentPath) {
        const documents = (value as { documents?: Record<string, unknown> } | undefined)?.documents
        if (documents) store.seed(documents)
      }
      const routes = readAheadRoutes(value)
      const signature = routes.join('\n')
      if ((scheduled.get(path) ?? '') === signature) return
      scheduled.set(path, signature)
      // Count a paired address within the same document budget at every width.
      hinted.push(...routes.flatMap(to => {
        if (!to.startsWith('/dashboard/')) return []
        const chain = resolveDashboardLevels(to)
        const leaf = chain.at(-1)
        return chain.slice(leaf?.beside && leaf.thirdPane ? -2 : -1)
      }).slice(0, DASHBOARD_READ_AHEAD_LIMIT)
        // A reservation reads when its detail opens. A phone shows only the conversation.
        .filter(level => level.id !== 'booking-details' && level.org === current?.org && (lg || !(level.beside && level.thirdPane))))
      if (ready) pump()
    }
    const unwatch = store.watch(schedule)
    const unquiet = store.whenQuiet(() => {
      if (running) return
      whenIdle(0)
      pump()
    })
    for (const path of sources) schedule(path, store.drawn(path))
    const focus = (event: FocusEvent) => {
      const link = event.target
      if (link instanceof HTMLAnchorElement && link.closest('[data-shell="nav"]')) intent(link.pathname + link.search)
    }
    const committed = () => whenIdle(0)
    if (web) {
      window.addEventListener('focusin', focus)
      // Bubbling, so a tab's own press marks its read as intended first.
      window.addEventListener('pointerdown', interacted)
      window.addEventListener('keydown', interacted)
      window.addEventListener('wheel', interacted, { passive: true })
    }
    if (openingCalendar()) window.addEventListener(dashboardFrameCommit, committed, { once: true })
    else whenIdle(0)
    return () => {
      visit.abort()
      running?.controller.abort()
      unscheduled()
      unwatch()
      unquiet()
      prefer.current = undefined
      pauseReadAhead.current = undefined
      if (web) {
        window.removeEventListener('focusin', focus)
        window.removeEventListener('pointerdown', interacted)
        window.removeEventListener('keydown', interacted)
        window.removeEventListener('wheel', interacted)
        window.removeEventListener(dashboardFrameCommit, committed)
      }
    }
  }, [store, url, destinationDocument, foregroundDocument, arrangement, lg, covered, offline, failure, tabDocuments, active])
  const go = (to: string) => { open({ to, presentation: 'page' }).then(() => setNavigationError(''), (cause: unknown) => setNavigationError(say(cause))) }
  // Search reads the Menu of the workspace the reader is in; account screens are the personal one, even inside a business's shell.
  const searchDocument = chrome && (personal || path.startsWith('/dashboard/account') || !menu) ? chrome.account_menu : menu?.document.endpoint
  const searchHost = useMemo<DashboardHost>(() => ({ ...paneHost, closed: () => setSearchOpen(false) }), [paneHost])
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

  return <LinkOrigin.Provider value={host.apiBaseUrl}><CloseLabel.Provider value={chrome?.close_label}><Unreachable.Provider value={failureWords}><EmptyDateLabel.Provider value={chrome?.empty_date_label}><DialogsHidden.Provider value={hideContent || Boolean(covered)}><View {...data({ shell: 'root' })} onTouchStart={web ? undefined : () => pauseReadAhead.current?.()} style={{ flex: 1, minHeight: 0, backgroundColor: overOpener && !hideContent ? 'transparent' : ink.background }}>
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
    {/* The bottom tabs must not inherit the header's measured label widths when the window narrows. */}
    {native && nav ? <View key={navFirst ? 'header' : 'tabs'} accessibilityElementsHidden={sheet} importantForAccessibility={sheet ? 'no-hide-descendants' : 'auto'} style={{ position: 'absolute', left: 0, right: 0, zIndex: sheet ? 0 : 2,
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
  </View></DialogsHidden.Provider></EmptyDateLabel.Provider></Unreachable.Provider></CloseLabel.Provider></LinkOrigin.Provider>
})
