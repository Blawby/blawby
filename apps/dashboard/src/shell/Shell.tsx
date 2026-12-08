import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Image, Modal, Platform, Pressable, Text, useColorScheme, View } from 'react-native'
import { dashboardPresentation } from '../../../../shared/dashboard-presentation'
import { resolveDashboardLevels, type DashboardLevel } from '../../../../shared/dashboard-route'
import { Dashboard } from '../Dashboard'
import { preloadScreen } from '../screens'
import { FailureCard } from '../FailureCard'
import type { DashboardHost, ShellProps } from '../host'
import { CircleAlert, Menu, Search, X } from '../Glyphs'
import { fontStyle } from '../fonts'
import { CloseLabel, LinkOrigin, useLink } from '../catalog/link'
import { WorkspaceTabs } from '../WorkspaceTabs'
import { data, useBreakpoints } from './breakpoints'
import { Panes, type Ink } from './Panes'
import { Backdrop } from '../Backdrop'
import { createDocuments } from './documents'

/** How long a tab's document read ahead stays current enough not to read again on the next hover or press. */
const FRESH_MS = 10_000
/** The row a layout or catalog document opens beside it on a wide screen. */
const autoOpen = (value: unknown) => {
  if (typeof value !== 'object' || value === null) return undefined
  const { screen, auto_open } = value as { screen?: { auto_open?: unknown }; auto_open?: unknown }
  const opens = screen?.auto_open ?? auto_open
  return typeof opens === 'string' ? opens : undefined
}

function Avatar({ name, image, size, ink }: { name: string; image: string | null; size: number; ink: Ink }) {
  return image ? <Image accessibilityIgnoresInvertColors source={{ uri: image }} style={{ width: size, height: size, borderRadius: size / 2 }} />
    : <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.card }}>
      <Text style={{ color: ink.secondary, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 500) }}>{name.split(/\s+/).map(part => part.slice(0, 1)).join('').slice(0, 2).toUpperCase()}</Text></View>
}

/**
 * The dashboard around every screen, on the web and in the apps: the workspace's tabs (a top bar from the tablet width, a bottom bar below it), the
 * URL's panes, the Menu beside them, search, and what the shell has to say about the session. Everything it draws comes from the server's workspace
 * description and the documents the panes read.
 */
export function DashboardShell({ host, url, levels, workspace, personal, covered, scopeKnown, account, unread, impersonating, notice, failure, missing, alert, colorScheme, initialDocuments }: ShellProps) {
  const bp = useBreakpoints()
  const systemScheme = useColorScheme()
  const scheme = (colorScheme ?? systemScheme) === 'dark' ? 'dark' : 'light'
  const ink = (workspace?.presentation ?? dashboardPresentation)[scheme]
  const link = useLink()
  const web = Platform.OS === 'web'
  const [menuOpen, setMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState('')
  const [navigationError, setNavigationError] = useState('')
  const path = url.split('?')[0]!
  const chrome = workspace?.chrome
  // The tabs' documents, read ahead so opening a tab draws its content at once.
  const latestHost = useRef(host)
  latestHost.current = host
  const documents = useRef<ReturnType<typeof createDocuments>>(undefined)
  documents.current ??= createDocuments(() => latestHost.current.request)
  const store = documents.current
  // A flow that creates an organization has no tabs.
  const tabs = !workspace || scopeKnown === false || levels.some(level => level.tabs === false) ? [] : workspace.sections
  const active = levels.at(-1)?.tab
  const menu = tabs.find(section => section.id === 'menu')
  // Each tab's document, read ahead after the first paint, again when the reader leaves a tab (the one left is then read too), and when the reader points at the tab, so opening it draws its content at once.
  const tabDocuments = useMemo(() => new Map(tabs.filter(section => section.id !== 'menu')
    .map(section => [section.to, resolveDashboardLevels(section.to).at(-1)] as const)
    .filter((entry): entry is readonly [string, DashboardLevel] => Boolean(entry[1]))), [tabs])
  // A tab's screen draws once, hidden, after its document is read ahead, so the first click on it pays no first-use cost: the browser's style rules,
  // the document's schema and the screen's code are ready.
  const drawnAhead = useRef(new Set<string>())
  const shownPaths = useRef(new Set<string>())
  for (const level of levels) shownPaths.current.add(level.documentPath)
  // The tab on screen was read with the page or by its panes, and its screen is drawn: reading or drawing it ahead again repeats that work.
  const activeTab = useRef(active)
  activeTab.current = active
  const [drawingAhead, setDrawingAhead] = useState<readonly { level: DashboardLevel; document: unknown }[]>([])
  const aheadHost = useMemo<DashboardHost>(() => ({
    ...host, titled: undefined, loaded: undefined, closed: undefined, changed: undefined,
    openRoute: () => Promise.reject(new Error('A screen drawn ahead of its tab does not navigate')),
    dismiss: () => Promise.reject(new Error('A screen drawn ahead of its tab does not navigate')),
  }), [host])
  useEffect(() => {
    if (!drawingAhead.length) return
    const timer = setTimeout(() => setDrawingAhead([]), 0)
    return () => clearTimeout(timer)
  }, [drawingAhead])
  // Beside an empty pane a wide screen opens the row a document names (Panes), and that row the one its own document names (a conversation, then
  // its reservation), so each of those documents is read ahead with it.
  const opensBeside = bp.known && bp.lg
  // A tab's code downloads beside its document, so it draws on the click without waiting for either; it is drawn ahead once both are here.
  const readAhead = (level: DashboardLevel) => Promise.all([store.prefetch(level.documentPath, FRESH_MS), preloadScreen(level.screen)]).then(async ([value]) => {
    if (web && value !== undefined && !drawnAhead.current.has(level.documentPath) && !shownPaths.current.has(level.documentPath)) {
      drawnAhead.current.add(level.documentPath)
      setDrawingAhead(drawing => [...drawing, { level, document: value }])
    }
    for (let hop = 0, document = value; opensBeside && hop < 3; hop++) {
      const opens = autoOpen(document)
      const beside = opens && resolveDashboardLevels(opens).at(-1)?.documentPath
      if (!beside) return
      document = await store.prefetch(beside, FRESH_MS)
    }
  })
  const intent = (to: string) => { const level = tabDocuments.get(to); if (level && level.tab !== activeTab.current) void readAhead(level) }
  useEffect(() => {
    if (!tabDocuments.size) return
    const ahead = () => { for (const to of tabDocuments.keys()) intent(to) }
    if (typeof requestIdleCallback === 'function') {
      const idle = requestIdleCallback(ahead, { timeout: 1000 })
      return () => cancelIdleCallback(idle)
    }
    const timer = setTimeout(ahead, 0)
    return () => clearTimeout(timer)
  }, [tabDocuments, store, opensBeside, active])
  const go = (to: string) => { host.openRoute({ to, presentation: 'page' }).then(() => setNavigationError(''), (cause: unknown) => setNavigationError(cause instanceof Error ? cause.message : String(cause))) }
  // Search reads the Menu of the workspace the reader is in; account screens are the personal one, even inside a business's shell.
  const searchDocument = chrome && (personal || path.startsWith('/dashboard/account') || !menu) ? chrome.account_menu : menu?.document.endpoint
  const searchHost = useMemo<DashboardHost>(() => ({ ...host, closed: () => setSearchOpen(false) }), [host])
  const menuHost = useMemo<DashboardHost>(() => ({ ...host, titled: undefined, loaded: undefined, closed: undefined }), [host])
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
  // A Menu row is a link, so choosing one moves the page under the Menu: it closes on the move. An inbox that opens its first thread, or a thread its reservation, has not left.
  const previous = useRef(path)
  useEffect(() => {
    const before = previous.current
    previous.current = path
    if (before === path) return
    const thread = /^(.*\/messages)\/([^/]+)/.exec(path)
    if (thread && before === thread[1]) return
    if (thread && /^(.*\/messages)\/([^/]+)/.exec(before)?.[2] === thread[2] && before.split('/').length === thread[1]!.split('/').length + 1 && path.startsWith(`${before}/reservation`)) return
    setMenuOpen(false)
  }, [path])

  if (failure) return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, backgroundColor: ink.background }}>
    <FailureCard failure={failure} ink={ink} origin={host.apiBaseUrl} testID="dashboard-context-error" />
  </View>

  const gutter = bp.sm ? 24 : 16
  const home = workspace?.sections[0]?.to ?? '/dashboard'
  const marked = (indicator?: string) => indicator === 'unread_conversations' ? unread : false
  // The top bar from md, the bottom bar below it. With no tabs there is no bottom bar either, so the bar shows at every width as identity only: the wordmark and the account.
  const topNav = bp.md || !tabs.length ? <View testID="dashboard-top-nav" role="banner" {...data({ shell: 'top-nav', ...(tabs.length ? { tabs: '' } : {}) })}
    style={{ height: 72, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: gutter, borderBottomWidth: 1, borderBottomColor: ink.border, backgroundColor: ink.background }}>
    <View style={{ flex: 1, flexDirection: 'row' }}>
      {chrome ? <Pressable accessibilityLabel={chrome.home_label} {...link(home, () => go(home))} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Image accessibilityIgnoresInvertColors source={{ uri: new URL(chrome.mark, host.apiBaseUrl).href }} style={{ width: 32, height: 32, borderRadius: 9 }} />
        {bp.lg ? <Text style={{ color: ink.body, fontSize: 20, lineHeight: 28, letterSpacing: -0.2, ...fontStyle('Jost', 400) }}>{chrome.wordmark}</Text> : null}
      </Pressable> : null}
    </View>
    {tabs.length && workspace ? <View role="navigation" aria-label={workspace.navigation.label} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 24 }}>
      {tabs.filter(section => section.id !== 'menu').map(section => {
        const selected = section.id === active
        const badge = marked(section.indicator)
        // The label is the link's name; the badge describes it, so Messages stays "Messages".
        return <Pressable key={section.id} {...link(section.to, () => go(section.to))} onHoverIn={() => intent(section.to)} onPressIn={() => intent(section.to)} accessibilityLabel={section.label} aria-current={selected ? 'page' : undefined}
          aria-describedby={badge ? `top-nav-unread-${section.id}` : undefined} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 8 }}>
          <Text testID="dashboard-nav-label" style={{ color: selected ? ink.text : ink.secondary, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', 500) }}>{section.label}</Text>
          {badge === 'unavailable' ? <View testID="dashboard-nav-unread-unavailable" nativeID={`top-nav-unread-${section.id}`} role="img" accessibilityLabel={workspace.navigation.unread_unavailable_label} style={{ marginLeft: 6 }}><CircleAlert size={workspace.navigation.badge_error_size} color={ink.accent} /></View>
            : badge ? <View testID="dashboard-nav-unread" nativeID={`top-nav-unread-${section.id}`} role="img" accessibilityLabel={workspace.navigation.unread_label}
              style={{ marginLeft: 6, width: workspace.navigation.badge_size, height: workspace.navigation.badge_size, borderRadius: workspace.navigation.badge_size, backgroundColor: ink.accent }} /> : null}
          {selected ? <View style={{ position: 'absolute', left: 16, right: 16, bottom: 0, height: 2, backgroundColor: ink.text }} /> : null}
        </Pressable>
      })}
    </View> : null}
    <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 12 }}>
      {chrome && account ? <Pressable testID="dashboard-account-link" accessibilityLabel={chrome.account_label.replace('{name}', account.name)} {...link(chrome.account_to, () => go(chrome.account_to))}>
        <Avatar name={account.name} image={account.image} size={40} ink={ink} /></Pressable> : null}
      {menu ? <Pressable testID="dashboard-top-nav-menu-button" accessibilityRole="button" accessibilityLabel={menu.label} aria-current={active === 'menu' ? 'page' : undefined} onPress={() => setMenuOpen(true)}
        style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: active === 'menu' ? `${ink.accent}1A` : ink.card }}>
        <Menu size={20} color={active === 'menu' ? ink.accent : ink.text} /></Pressable> : null}
    </View>
  </View> : null

  return <LinkOrigin.Provider value={host.apiBaseUrl}><CloseLabel.Provider value={chrome?.close_label}><View {...data({ shell: 'root' })} style={{ flex: 1, minHeight: 0, backgroundColor: ink.background }}>
    {notice ? <View testID="dashboard-status-banner" accessibilityRole="alert" style={{ height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: gutter, backgroundColor: ink.accent }}>
      <CircleAlert size={18} color={ink.background} />
      <Text numberOfLines={1} style={{ color: ink.background, fontSize: 14, fontWeight: '600', flexShrink: 1 }}>{notice.title}</Text>
      {chrome ? <Pressable accessibilityRole="button" onPress={notice.retry} style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: ink.background }}>
        <Text style={{ color: ink.background, fontSize: 13 }}>{chrome.retry_label}</Text></Pressable> : null}
    </View> : null}
    {topNav}
    {navigationError ? <Text accessibilityRole="alert" style={{ color: ink.accent, padding: 12 }}>{navigationError}</Text> : null}
    {levels.length ? <Panes host={host} url={url} levels={levels} bp={bp} ink={ink} labels={chrome} colorScheme={scheme} initialDocuments={initialDocuments} held={store.held}
      covered={covered} menuTo={menu?.to} openSearch={() => setSearchOpen(true)} /> : <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      {missing ? <Text accessibilityRole="alert" style={{ color: ink.text, fontSize: 16, textAlign: 'center' }}>{missing}</Text> : null}
    </View>}
    {tabs.length && workspace && !bp.md ? <WorkspaceTabs workspace={workspace} active={active} unread={unread} colorScheme={scheme} select={go} intent={intent} /> : null}

    {impersonating && chrome ? <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center', paddingHorizontal: bp.sm ? 0 : 16 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 12, maxWidth: '100%', paddingHorizontal: 24, paddingVertical: 16,
        borderTopLeftRadius: 16, borderTopRightRadius: 16, borderWidth: 1, borderBottomWidth: 0, borderColor: ink.accent, backgroundColor: ink.background }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: ink.accent }} />
        <Text numberOfLines={1} style={{ color: ink.text, fontSize: 14, fontWeight: '600', flexShrink: 1 }}>{chrome.impersonating_label.replace('{name}', impersonating)}</Text>
        {stopError ? <Text accessibilityRole="alert" style={{ color: ink.accent, fontSize: 12 }}>{stopError}</Text> : null}
        <Pressable accessibilityRole="button" disabled={stopping} onPress={() => {
          const account = host.account
          if (!account) { setStopError('This host cannot change the account.'); return }
          setStopping(true)
          setStopError('')
          account.stopImpersonating().catch((cause: unknown) => setStopError(cause instanceof Error ? cause.message : String(cause))).finally(() => setStopping(false))
        }} style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, backgroundColor: ink.card, borderWidth: 1, borderColor: ink.border }}>
          {stopping ? <ActivityIndicator size="small" /> : null}
          <Text style={{ color: ink.text, fontSize: 12, fontWeight: '600' }}>{chrome.stop_impersonating_label}</Text></Pressable>
      </View>
    </View> : null}

    {alert && chrome ? <View pointerEvents="box-none" style={{ position: 'absolute', left: 16, right: 16, top: 16, alignItems: 'center' }}>
      <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, width: '100%', maxWidth: 448, padding: 16, borderRadius: 12, backgroundColor: ink.card, borderWidth: 1, borderColor: ink.accent }}>
        <CircleAlert size={18} color={ink.accent} />
        <Text style={{ flex: 1, color: ink.text, fontSize: 14 }}>{alert.message}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={chrome.close_label} onPress={alert.dismiss}><X size={18} color={ink.text} /></Pressable>
      </View>
    </View> : null}

    {menuOpen && menu && chrome ? <Modal visible transparent animationType="fade" presentationStyle="overFullScreen" accessibilityLabel={menu.label} onRequestClose={() => setMenuOpen(false)}>
      <LinkOrigin.Provider value={host.apiBaseUrl}>
        <Backdrop onPress={() => setMenuOpen(false)} color="rgba(16,21,39,0.46)" />
        <View accessibilityViewIsModal testID="dashboard-menu" tabIndex={-1} {...data({ shell: 'sheet' })} style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width: '100%', maxWidth: 448, backgroundColor: ink.background, borderLeftWidth: 1, borderLeftColor: ink.border }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 64, paddingHorizontal: gutter, borderBottomWidth: 1, borderBottomColor: ink.border }}>
            <Text accessibilityRole="header" style={{ flex: 1, color: ink.text, fontSize: 16, ...fontStyle('Jost', 600) }}>{menu.label}</Text>
            {personal ? null : <Pressable testID="dashboard-search" accessibilityRole="button" accessibilityLabel={chrome.search_label} onPress={() => { setMenuOpen(false); setSearchOpen(true) }}
              style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}><Search size={20} color={ink.text} /></Pressable>}
            <Pressable accessibilityRole="button" accessibilityLabel={chrome.close_label} onPress={() => setMenuOpen(false)} style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}><X size={20} color={ink.text} /></Pressable>
          </View>
          <View style={{ flex: 1, minHeight: 0, padding: gutter }}>
            <Dashboard key={menu.document.endpoint} screen="catalog" documentPath={menu.document.endpoint} host={menuHost} route={url} colorScheme={scheme}
              unreadable={{ title: chrome.load_failure_label.replace('{name}', menu.label), image: chrome.load_failure_image, retry_label: chrome.retry_label }} />
          </View>
        </View>
      </LinkOrigin.Provider>
    </Modal> : null}

    {searchOpen && searchDocument ? <Dashboard screen="search" documentPath={searchDocument} host={searchHost} route={url} colorScheme={scheme} /> : null}
    {/* Laid out at the page's size but invisible and out of reach, so a screen that sizes itself to its frame draws all of itself. */}
    {drawingAhead.length ? <View aria-hidden pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0, zIndex: -1 }}>
      {drawingAhead.map(({ level, document }) => <Dashboard key={level.documentPath} screen={level.screen} documentPath={level.documentPath} host={aheadHost}
        initialDocument={document} colorScheme={scheme} />)}
    </View> : null}
  </View></CloseLabel.Provider></LinkOrigin.Provider>
}
