import React, { startTransition, useEffect, useState } from 'react'
import { Image, Platform, Pressable, Text, View, type ViewStyle } from 'react-native'
import type { ShellWorkspace } from '../host'
import { icons } from '../icons'
import { fontStyle } from '../fonts'
import { CircleAlert, Menu } from '../Glyphs'
import { alpha } from '../catalog/ink'
import { useLink } from '../catalog/link'
import { data, useAt } from './breakpoints'
import type { Ink } from './Panes'

type Section = ShellWorkspace['sections'][number]

/**
 * The workspace's navigation: one bar, one set of links. Below the tablet width it is the bottom tab bar, each tab its picture over its label; from
 * there it is the top bar, the wordmark at its start, the tabs' labels in its middle and the account and the Menu at its end. With no tabs it is the
 * top bar at every width, as identity only: the wordmark and the account. On the web the page's CSS arranges it for the width.
 */
export function ShellNav({ workspace, tabs, active, unread, ink, account, origin, go, intent }: {
  workspace: ShellWorkspace
  tabs: readonly Section[]
  active?: string
  unread?: boolean | 'unavailable'
  ink: Ink
  account?: { name: string; image: string | null }
  origin: string
  go(to: string): void
  /** The reader is about to choose `to`: hovering or pressing it. */
  intent(to: string): void
}) {
  const at = useAt()
  const link = useLink()
  const web = Platform.OS === 'web'
  // On the web the top bar's own pieces (the wordmark, the account, the Menu's round button) are built after the page first draws: a phone, where
  // CSS hides them, does none of their work before its content. Their boxes are held from the start, so nothing moves as they arrive.
  const [top, setTop] = useState(!web)
  useEffect(() => { if (!top) startTransition(() => setTop(true)) }, [top])
  const { navigation: nav, chrome } = workspace
  // With no tabs there is no bottom bar: the top bar at every width.
  const pick = <T,>(bottom: T, top: T, unitless?: boolean): T => tabs.length ? at('md', bottom, top, unitless) : top
  const shown = (bottom: boolean, top: boolean) => pick<ViewStyle['display']>(bottom ? 'flex' : 'none', top ? 'flex' : 'none')
  // In the apps a phone's bar is a tab bar to assistive technology; `at` gives the apps their width's own value.
  const tabBar = !web && pick(true, false)
  const home = workspace.sections[0]?.to ?? '/dashboard'
  const menu = tabs.find(section => section.id === 'menu')
  const others = tabs.filter(section => section !== menu)
  const gutter = at('sm', 16, 24)
  const linkProps = (section: Section, selected: boolean) => web || !tabBar
    ? { ...link(section.to, () => go(section.to)), 'aria-current': selected ? 'page' as const : undefined }
    : { accessibilityRole: 'tab' as const, accessibilityState: { selected }, onPress: () => go(section.to) }
  const label = (section: Section, selected: boolean, top: string) => <Text testID="dashboard-nav-label" style={{ color: pick(selected ? ink.accent : ink.secondary, top),
    fontFamily: pick(fontStyle(nav.font_family, selected ? nav.selected_font_weight : nav.font_weight).fontFamily, fontStyle('Poppins', 500).fontFamily), fontSize: pick(nav.font_size, 14), lineHeight: pick(undefined, 20) }}>{section.label}</Text>
  // The unread mark sits on a tab's picture in the bottom bar and after its label in the top bar.
  const mark = (section: Section, place: 'picture' | 'label') => {
    const marked = section.indicator === 'unread_conversations' ? unread : false
    if (!marked) return null
    const style: ViewStyle = place === 'picture' ? { position: 'absolute' as const, right: -nav.badge_offset_x, top: nav.badge_offset_y } : { marginLeft: 6, display: shown(false, true) }
    return marked === 'unavailable' ? <View testID="dashboard-nav-unread-unavailable" role="img" accessibilityLabel={nav.unread_unavailable_label} style={style}><CircleAlert size={nav.badge_error_size} color={ink.accent} /></View>
      : <View testID="dashboard-nav-unread" role="img" accessibilityLabel={nav.unread_label} style={[style, { width: nav.badge_size, height: nav.badge_size, borderRadius: nav.badge_size, backgroundColor: ink.accent }]} />
  }
  const picture = (section: Section, color: string) => {
    const Icon = icons[section.icon as keyof typeof icons]
    return <View style={{ display: shown(true, false), width: nav.icon_size, height: nav.icon_size }}>
      {Icon ? <Icon size={nav.icon_size} color={color} /> : null}
      {mark(section, 'picture')}
    </View>
  }
  // A cell of the bottom bar shares its width with every other; in the top bar a tab is its label with a line under it while it is open.
  const cell = { flexGrow: pick(1, 0, true), flexBasis: pick<number | 'auto'>(0, 'auto'), minWidth: 0, alignItems: 'center' as const, justifyContent: 'center' as const }
  return <View testID="dashboard-nav" {...data({ shell: 'nav' })} {...(web ? { role: 'navigation' as const, 'aria-label': nav.label } : tabBar ? { accessibilityRole: 'tablist' as const } : {})}
    // On the web the bar is first in the page and the CSS sets it under the panes below the tablet width; the apps draw it where it stands.
    style={{ ...web && { order: pick('1', '0') }, flexDirection: 'row', alignItems: 'center', gap: pick(0, 16), height: pick(nav.height, 72), paddingHorizontal: pick(0, gutter),
      borderTopWidth: pick(nav.border_width, 0), borderBottomWidth: pick(0, 1), borderColor: ink.border, backgroundColor: ink.background }}>
    <View style={{ display: shown(false, true), flex: 1, flexDirection: 'row', minHeight: 32 }}>
      {top ? <Pressable accessibilityLabel={chrome.home_label} {...link(home, () => go(home))} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Image accessibilityIgnoresInvertColors source={{ uri: new URL(chrome.mark, origin).href }} style={{ width: 32, height: 32, borderRadius: 9 }} />
        <Text style={{ display: at('lg', 'none', 'flex'), color: ink.body, fontSize: 20, lineHeight: 28, letterSpacing: -0.2, ...fontStyle('Jost', 400) }}>{chrome.wordmark}</Text>
      </Pressable> : null}
    </View>
    {others.length ? <View style={{ flexGrow: pick(others.length, 0, true), flexBasis: pick<number | 'auto'>(0, 'auto'), alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: pick(0, 24) }}>
      {others.map(section => {
        const selected = section.id === active
        return <Pressable key={section.id} {...linkProps(section, selected)} accessibilityLabel={section.label} onHoverIn={() => intent(section.to)} onPressIn={() => intent(section.to)}
          style={{ ...cell, alignSelf: pick('stretch', 'center'), flexDirection: pick('column', 'row'), gap: pick(nav.gap, 0), paddingHorizontal: pick(0, 16), paddingVertical: pick(0, 8) }}>
          {picture(section, selected ? ink.accent : ink.secondary)}
          {label(section, selected, selected ? ink.text : ink.secondary)}
          {mark(section, 'label')}
          {selected ? <View style={{ display: shown(false, true), position: 'absolute', left: 16, right: 16, bottom: 0, height: 2, backgroundColor: ink.text }} /> : null}
        </Pressable>
      })}
    </View> : null}
    <View style={{ flexGrow: pick(menu ? 1 : 0, 1, true), flexShrink: 1, flexBasis: 0, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', justifyContent: pick('center', 'flex-end'), gap: 12 }}>
      {account ? top ? <Pressable testID="dashboard-account-link" accessibilityLabel={chrome.account_label.replace('{name}', account.name)} {...link(chrome.account_to, () => go(chrome.account_to))} style={{ display: shown(false, true) }}>
        <Avatar name={account.name} image={account.image} ink={ink} /></Pressable> : <View style={{ display: shown(false, true), width: 40, height: 40 }} /> : null}
      {/* The Menu is a page, as the bottom bar's Menu is: its link shows it beside nothing, read ahead like every tab. */}
      {menu ? <Pressable testID="dashboard-nav-menu" {...linkProps(menu, active === 'menu')} accessibilityLabel={menu.label} onHoverIn={() => intent(menu.to)} onPressIn={() => intent(menu.to)}
        style={{ ...cell, alignSelf: pick('stretch', 'center'), flexDirection: 'column', gap: pick(nav.gap, 0), width: pick(undefined, 40), height: pick(undefined, 40), borderRadius: pick(0, 20),
          backgroundColor: pick('transparent', active === 'menu' ? alpha(ink.accent, 0.1) : ink.card) }}>
        {picture(menu, active === 'menu' ? ink.accent : ink.secondary)}
        <View style={{ display: shown(false, true), width: 20, height: 20 }}>{top ? <Menu size={20} color={active === 'menu' ? ink.accent : ink.text} /> : null}</View>
        <View style={{ display: shown(true, false) }}>{label(menu, active === 'menu', ink.text)}</View>
      </Pressable> : null}
    </View>
  </View>
}

function Avatar({ name, image, ink }: { name: string; image: string | null; ink: Ink }) {
  return image ? <Image accessibilityIgnoresInvertColors source={{ uri: image }} style={{ width: 40, height: 40, borderRadius: 20 }} />
    : <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.card }}>
      <Text style={{ color: ink.secondary, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 500) }}>{name.split(/\s+/).map(part => part.slice(0, 1)).join('').slice(0, 2).toUpperCase()}</Text></View>
}
