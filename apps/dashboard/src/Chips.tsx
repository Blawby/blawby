import React from 'react'
import { Platform, Pressable, ScrollView, type TextStyle, type ViewStyle } from 'react-native'
import { Text } from './Typography'
import { dashboardFilterChip as filter, type DashboardPresentation } from '../../../shared/dashboard-presentation'
import { documentFont } from './fonts'

type Ink = DashboardPresentation['light']

/** A filter chip, the one every screen draws: an outlined pill, filled in the text colour when it is the chosen one. */
export function chipStyle(ink: Ink, selected: boolean): { box: ViewStyle; label: TextStyle } {
  return {
    box: { minHeight: filter.min_height, paddingHorizontal: filter.padding_x, borderRadius: filter.radius, borderWidth: filter.border_width, alignItems: 'center', justifyContent: 'center',
      borderColor: selected ? ink.text : ink.border, backgroundColor: selected ? ink.text : ink.background },
    label: { color: selected ? ink.background : ink.text, fontSize: filter.font_size, lineHeight: filter.line_height, textAlign: 'center', ...documentFont(filter) },
  }
}

/** A row of chips: one line that scrolls sideways and never wraps. On the web the scrollbar stays hidden; a wheel, a drag or the keyboard moves it. */
export function ChipRow({ children, gap = 8, style, ...rest }: React.ComponentProps<typeof ScrollView> & { gap?: number }) {
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" {...rest}
    style={[{ flexGrow: 0, flexShrink: 1, maxWidth: '100%' }, style]} contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap }}>{children}</ScrollView>
}

export function Chip({ label, selected, ink, onPress, ...rest }: { label: string; selected: boolean; ink: Ink; onPress(): void } & Omit<React.ComponentProps<typeof Pressable>, 'style' | 'children' | 'onPress'>) {
  const chip = chipStyle(ink, selected)
  return <Pressable {...rest} onPress={onPress} style={[chip.box, Platform.OS === 'web' && { cursor: 'pointer' }]}><Text style={chip.label}>{label}</Text></Pressable>
}
