import React from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { icons } from './icons'
import { fontStyle } from './fonts'
import { CircleAlert } from './Glyphs'
import { useLink } from './catalog/link'
import { data } from './shell/breakpoints'

/** The part of the server's workspace description the tabs draw (`utils/workspace-description.ts`). */
export interface WorkspaceTabsDescription {
  presentation: DashboardPresentation
  navigation: { height: number; icon_size: number; gap: number; font_family: 'Poppins' | 'Jost'; font_size: number; font_weight: number; selected_font_weight: number
    badge_size: number; badge_error_size: number; badge_offset_x: number; badge_offset_y: number; border_width: number; label: string; unread_label: string; unread_unavailable_label: string }
  sections: Array<{ id: string; label: string; icon: string; to: string; indicator?: 'unread_conversations' }>
}

/** The workspace's bottom tabs, drawn from the sections and sizes the server's workspace description names. Unread that could not be read is marked as such, never shown stale. */
export function WorkspaceTabs({ workspace, active, unread, colorScheme, select }: {
  workspace: WorkspaceTabsDescription
  active?: string
  unread?: boolean | 'unavailable'
  colorScheme: 'light' | 'dark'
  select(to: string): void
}) {
  const ink = workspace.presentation[colorScheme]
  const nav = workspace.navigation
  const link = useLink()
  const web = Platform.OS === 'web'
  return <View testID="dashboard-mobile-nav" {...data({ shell: 'bottom-nav' })} {...(web ? { role: 'navigation' as const, 'aria-label': nav.label } : { accessibilityRole: 'tablist' as const })}
    style={{ flexDirection: 'row', height: nav.height, borderTopWidth: nav.border_width, borderTopColor: ink.border, backgroundColor: ink.background }}>
    {workspace.sections.map(section => {
      const Icon = icons[section.icon as keyof typeof icons]
      const selected = section.id === active
      const color = selected ? ink.accent : ink.secondary
      const marked = section.indicator === 'unread_conversations' ? unread : false
      return <Pressable key={section.id} testID={section.id === 'menu' ? 'dashboard-mobile-nav-menu-link' : undefined} accessibilityLabel={section.label}
        {...(web ? { ...link(section.to, () => select(section.to)), 'aria-current': selected ? 'page' as const : undefined } : { accessibilityRole: 'tab' as const, accessibilityState: { selected }, onPress: () => select(section.to) })}
        style={{ flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', gap: nav.gap }}>
        <View style={{ width: nav.icon_size, height: nav.icon_size }}>
          {Icon && <Icon size={nav.icon_size} color={color} />}
          {marked === 'unavailable' ? <View accessibilityLabel={nav.unread_unavailable_label} style={{ position: 'absolute', right: -nav.badge_offset_x, top: nav.badge_offset_y }}><CircleAlert size={nav.badge_error_size} color={ink.accent} /></View>
            : marked ? <View accessibilityLabel={nav.unread_label} testID="dashboard-nav-unread"
              style={{ position: 'absolute', right: -nav.badge_offset_x, top: nav.badge_offset_y, width: nav.badge_size, height: nav.badge_size, borderRadius: nav.badge_size, backgroundColor: ink.accent }} /> : null}
        </View>
        <Text testID="dashboard-nav-label" style={{ color, ...fontStyle(nav.font_family, selected ? nav.selected_font_weight : nav.font_weight), fontSize: nav.font_size }}>{section.label}</Text>
      </Pressable>
    })}
  </View>
}
