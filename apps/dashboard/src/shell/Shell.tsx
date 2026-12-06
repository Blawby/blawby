import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Image, Modal, Platform, Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native'
import type { DashboardLevel } from '../../../../shared/dashboard-route'
import { dashboardPresentation } from '../../../../shared/dashboard-presentation'
import { Dashboard } from '../Dashboard'
import type { DashboardHost } from '../host'
import { CircleAlert, Menu, Search, X } from '../Glyphs'
import { fontStyle } from '../fonts'
import { LinkOrigin, useLink } from '../catalog/link'
import { WorkspaceTabs, type WorkspaceTabsDescription } from '../WorkspaceTabs'
import { data, useBreakpoints } from './breakpoints'
import { Panes, type Ink } from './Panes'

/** The part of the server's workspace description the shell draws (`utils/workspace-description.ts`). */
export interface ShellWorkspace extends WorkspaceTabsDescription {
  chrome: { wordmark: string; home_label: string; back_label: string; close_label: string; search_label: string; account_label: string; account_to: string; account_menu: string; mark: string
    retry_label: string; impersonating_label: string; stop_impersonating_label: string }
  sections: Array<WorkspaceTabsDescription['sections'][number] & { document: { endpoint: string } }>
}
export interface ShellProps {
  host: DashboardHost
  /** The dashboard URL on screen, with its query. */
  url: string
  /** The URL's chain of panes (`resolveDashboardLevels`). */
  levels: readonly DashboardLevel[]
  /** The workspace the reader is in: a business's, or their own. Absent until it is known. */
  workspace?: ShellWorkspace
  /** The reader is in their own workspace, not a business's. */
  personal: boolean
  /** The reader, for the account link. */
  account?: { name: string; image: string | null }
  /** A conversation has something unread; `unavailable` when that could not be read. */
  unread?: boolean | 'unavailable'
  /** The person an administrator is signed in as. */
  impersonating?: string
  /** A background read of the shell failed while what it had is still on screen. */
  notice?: { title: string; retry(): void }
  /** The shell could not be read at all. */
  failure?: { title: string; message: string; detail?: string; image: string; retry_label: string; retry(): void }
  /** A refused change of workspace stays on screen: the session did not move. */
  alert?: { message: string; dismiss(): void }
  colorScheme?: 'light' | 'dark'
  /** The documents the server read for the first paint, by their path. */
  initialDocuments?: Readonly<Record<string, unknown>>
}

function Avatar({ name, image, size, ink }: { name: string; image: string | null; size: number; ink: Ink }) {
  return image ? <Image accessibilityIgnoresInvertColors source={{ uri: image }} style={{ width: size, height: size, borderRadius: size / 2 }} />
    : <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.border }}>
      <Text style={{ color: ink.text, fontSize: size * 0.4, fontWeight: '600' }}>{name.split(/\s+/).map(part => part.slice(0, 1)).join('').slice(0, 2).toUpperCase()}</Text></View>
}

/**
 * The dashboard around every screen, on the web and in the apps: the workspace's tabs (a top bar from the tablet width, a bottom bar below it), the
 * URL's panes, the Menu beside them, search, and what the shell has to say about the session. Everything it draws comes from the server's workspace
 * description and the documents the panes read.
 */
export function DashboardShell({ host, url, levels, workspace, personal, account, unread, impersonating, notice, failure, alert, colorScheme, initialDocuments }: ShellProps) {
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
  // A flow that creates an organization has no tabs.
  const tabs = !workspace || levels.some(level => level.tabs === false) ? [] : workspace.sections
  const active = levels.at(-1)?.tab
  const menu = tabs.find(section => section.id === 'menu')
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

  if (failure) return <View testID="dashboard-context-error" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, backgroundColor: ink.background }}>
    <View style={{ width: '100%', maxWidth: 576, padding: dashboardPresentation.card_padding, borderRadius: dashboardPresentation.corner_radius, backgroundColor: ink.card, borderWidth: 1, borderColor: ink.border }}>
      <Image accessibilityIgnoresInvertColors source={{ uri: new URL(failure.image, host.apiBaseUrl).href }} resizeMode="contain" style={{ width: 112, height: 112, marginBottom: 16 }} />
      <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 20, ...fontStyle('Jost', 600) }}>{failure.title}</Text>
      <Text style={{ color: ink.secondary, fontSize: 14, marginTop: 12 }}>{failure.message}</Text>
      {failure.detail ? <Text style={{ color: ink.secondary, fontSize: 12, marginTop: 8 }}>{failure.detail}</Text> : null}
      <Pressable accessibilityRole="button" onPress={failure.retry} style={{ alignSelf: 'flex-start', marginTop: 24, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8, backgroundColor: ink.accent }}>
        <Text style={{ color: ink.background, fontWeight: '600' }}>{failure.retry_label}</Text></Pressable>
    </View>
  </View>

  const gutter = bp.sm ? 24 : 16
  const home = workspace?.sections[0]?.to ?? '/dashboard'
  const marked = (indicator?: string) => indicator === 'unread_conversations' ? unread : false
  // With no tabs there is no bottom bar either, so the bar shows at every width as identity only: the wordmark and the account. On the web both bars are drawn and the page's CSS shows the one its width takes.
  const topNav = web || bp.md || !tabs.length ? <View testID="dashboard-top-nav" role="banner" {...data({ shell: 'top-nav', ...(tabs.length ? { tabs: '' } : {}) })}
    style={{ height: 72, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: gutter, borderBottomWidth: 1, borderBottomColor: ink.border, backgroundColor: ink.background }}>
    <View style={{ flex: 1, flexDirection: 'row' }}>
      {chrome ? <Pressable accessibilityLabel={chrome.home_label} {...link(home, () => go(home))} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Image accessibilityIgnoresInvertColors source={{ uri: new URL(chrome.mark, host.apiBaseUrl).href }} style={{ width: 32, height: 32, borderRadius: 9 }} />
        {bp.lg ? <Text style={{ color: ink.text, fontSize: 20, letterSpacing: -0.2, ...fontStyle('Jost', web ? 400 : 600) }}>{chrome.wordmark}</Text> : null}
      </Pressable> : null}
    </View>
    {tabs.length && workspace ? <View role="navigation" aria-label={workspace.navigation.label} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 24 }}>
      {tabs.filter(section => section.id !== 'menu').map(section => {
        const selected = section.id === active
        const badge = marked(section.indicator)
        return <Pressable key={section.id} {...link(section.to, () => go(section.to))} aria-current={selected ? 'page' : undefined} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 8 }}>
          <Text testID="dashboard-nav-label" style={{ color: selected ? ink.text : ink.secondary, fontSize: 14, ...fontStyle('Poppins', web ? 500 : 600) }}>{section.label}</Text>
          {badge === 'unavailable' ? <View testID="dashboard-nav-unread-unavailable" accessibilityLabel={workspace.navigation.unread_unavailable_label} style={{ marginLeft: 6 }}><CircleAlert size={workspace.navigation.badge_error_size} color={ink.accent} /></View>
            : badge ? <View testID="dashboard-nav-unread" accessibilityLabel={workspace.navigation.unread_label}
              style={{ marginLeft: 6, width: workspace.navigation.badge_size, height: workspace.navigation.badge_size, borderRadius: workspace.navigation.badge_size, backgroundColor: ink.accent }} /> : null}
          {selected ? <View style={{ position: 'absolute', left: 16, right: 16, bottom: 0, height: 2, backgroundColor: ink.text }} /> : null}
        </Pressable>
      })}
    </View> : null}
    <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 12 }}>
      {chrome && account ? <Pressable testID="dashboard-account-link" accessibilityLabel={chrome.account_label.replace('{name}', account.name)} {...link(chrome.account_to, () => go(chrome.account_to))}>
        <Avatar name={account.name} image={account.image} size={32} ink={ink} /></Pressable> : null}
      {menu ? <Pressable testID="dashboard-top-nav-menu-button" accessibilityRole="button" accessibilityLabel={menu.label} aria-current={active === 'menu' ? 'page' : undefined} onPress={() => setMenuOpen(true)}
        style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.card }}>
        <Menu size={20} color={active === 'menu' ? ink.accent : ink.text} /></Pressable> : null}
    </View>
  </View> : null

  return <LinkOrigin.Provider value={host.apiBaseUrl}><View {...data({ shell: 'root' })} style={{ flex: 1, minHeight: 0, backgroundColor: ink.background }}>
    {notice ? <View testID="dashboard-status-banner" accessibilityRole="alert" style={{ height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: gutter, backgroundColor: ink.accent }}>
      <CircleAlert size={18} color={ink.background} />
      <Text numberOfLines={1} style={{ color: ink.background, fontSize: 14, fontWeight: '600', flexShrink: 1 }}>{notice.title}</Text>
      {chrome ? <Pressable accessibilityRole="button" onPress={notice.retry} style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: ink.background }}>
        <Text style={{ color: ink.background, fontSize: 13 }}>{chrome.retry_label}</Text></Pressable> : null}
    </View> : null}
    {topNav}
    {navigationError ? <Text accessibilityRole="alert" style={{ color: ink.accent, padding: 12 }}>{navigationError}</Text> : null}
    {levels.length ? <Panes host={host} url={url} levels={levels} bp={bp} ink={ink} labels={chrome} colorScheme={scheme} initialDocuments={initialDocuments}
      menuTo={menu?.to} openSearch={() => setSearchOpen(true)} /> : <View style={{ flex: 1 }} />}
    {tabs.length && workspace && (web || !bp.md) ? <WorkspaceTabs workspace={workspace} active={active} unread={unread} colorScheme={scheme} select={go} /> : null}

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
        <Pressable accessible={false} focusable={false} tabIndex={-1} onPress={() => setMenuOpen(false)} style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(16,21,39,0.46)' }]} />
        <View accessibilityViewIsModal testID="dashboard-menu" style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width: '100%', maxWidth: 448, backgroundColor: ink.background, borderLeftWidth: 1, borderLeftColor: ink.border }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 64, paddingHorizontal: gutter, borderBottomWidth: 1, borderBottomColor: ink.border }}>
            <Text accessibilityRole="header" style={{ flex: 1, color: ink.text, fontSize: 16, ...fontStyle('Jost', 600) }}>{menu.label}</Text>
            {personal ? null : <Pressable testID="dashboard-search" accessibilityRole="button" accessibilityLabel={chrome.search_label} onPress={() => { setMenuOpen(false); setSearchOpen(true) }}
              style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}><Search size={20} color={ink.text} /></Pressable>}
            <Pressable accessibilityRole="button" accessibilityLabel={chrome.close_label} onPress={() => setMenuOpen(false)} style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}><X size={20} color={ink.text} /></Pressable>
          </View>
          <View style={{ flex: 1, minHeight: 0, padding: gutter }}>
            <Dashboard key={menu.document.endpoint} screen="catalog" documentPath={menu.document.endpoint} host={menuHost} route={url} colorScheme={scheme} />
          </View>
        </View>
      </LinkOrigin.Provider>
    </Modal> : null}

    {searchOpen && searchDocument ? <Dashboard screen="search" documentPath={searchDocument} host={searchHost} route={url} colorScheme={scheme} /> : null}
  </View></LinkOrigin.Provider>
}
