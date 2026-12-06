import React from 'react'
import { Pressable, Text, View } from 'react-native'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { icons } from './icons'
import { fontStyle } from './fonts'

/** The part of the server's workspace description the tabs draw (`utils/workspace-description.ts`). */
export interface WorkspaceTabsDescription {
  presentation: DashboardPresentation
  navigation: { height: number; icon_size: number; gap: number; font_family: 'Poppins' | 'Jost'; font_size: number; font_weight: number; selected_font_weight: number
    badge_size: number; badge_offset_x: number; badge_offset_y: number; border_width: number; unread_label: string }
  sections: Array<{ id: string; label: string; icon: string; to: string; indicator?: 'unread_conversations' }>
}

/** The workspace's bottom tabs, drawn from the sections and sizes the server's workspace description names. */
export function WorkspaceTabs({ workspace, active, unread, colorScheme, select }: {
  workspace: WorkspaceTabsDescription
  active?: string
  unread?: boolean
  colorScheme: 'light' | 'dark'
  select(to: string): void
}) {
  const ink = workspace.presentation[colorScheme]
  const nav = workspace.navigation
  return <View accessibilityRole="tablist" style={{ flexDirection: 'row', height: nav.height, borderTopWidth: nav.border_width, borderTopColor: ink.border, backgroundColor: ink.background }}>
    {workspace.sections.map(section => {
      const Icon = icons[section.icon as keyof typeof icons]
      const selected = section.id === active
      const color = selected ? ink.text : ink.secondary
      return <Pressable key={section.id} accessibilityRole="tab" accessibilityState={{ selected }} accessibilityLabel={section.label}
        onPress={() => select(section.to)} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: nav.gap }}>
        <View>
          {Icon && <Icon size={nav.icon_size} color={color} />}
          {section.indicator === 'unread_conversations' && unread && <View accessibilityLabel={nav.unread_label}
            style={{ position: 'absolute', right: -nav.badge_offset_x, top: nav.badge_offset_y, width: nav.badge_size, height: nav.badge_size, borderRadius: nav.badge_size, backgroundColor: ink.accent }} />}
        </View>
        <Text style={{ color, ...fontStyle(nav.font_family, selected ? nav.selected_font_weight : nav.font_weight), fontSize: nav.font_size }}>{section.label}</Text>
      </Pressable>
    })}
  </View>
}
