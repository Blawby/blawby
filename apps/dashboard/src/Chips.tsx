import React, { createContext, useCallback, useContext, useRef } from 'react'
import { Platform, Pressable, ScrollView, type TextStyle, type ViewStyle } from 'react-native'
import { Text } from './Typography'
import { dashboardFilterChip as filter, type DashboardPresentation } from '../../../shared/dashboard-presentation'
import { documentFont } from './fonts'
import { Picture } from './Picture'

type Ink = DashboardPresentation['light']

/** A filter chip, the one every screen draws: a grey pill with no edge, filled in the text colour when it is the chosen one. */
export function chipStyle(ink: Ink, selected: boolean): { box: ViewStyle; label: TextStyle } {
  return {
    box: { minHeight: filter.min_height, paddingHorizontal: filter.padding_x, borderRadius: filter.radius, alignItems: 'center', justifyContent: 'center', backgroundColor: selected ? ink.text : ink.border },
    label: { color: selected ? ink.background : ink.text, fontSize: filter.font_size, lineHeight: filter.line_height, textAlign: 'center', ...documentFont(filter) },
  }
}

type Place = { x: number; width: number }
const ChosenChip = createContext<((place: Place) => void) | undefined>(undefined)

/** A row of chips: one line that scrolls sideways, never wraps, and opens scrolled to its chosen chip. On the web the scrollbar stays hidden; a wheel, a drag or the keyboard moves it. */
export function ChipRow({ children, gap = 8, style, ...rest }: React.ComponentProps<typeof ScrollView> & { gap?: number }) {
  const row = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const width = useRef(0)
  const chosen = useRef<Place>(undefined)
  const reveal = useCallback(() => {
    if (width.current && chosen.current) row.current?.scrollTo({ x: Math.max(0, chosen.current.x + chosen.current.width - width.current), animated: false })
  }, [])
  const choose = useCallback((place: Place) => { chosen.current = place; reveal() }, [reveal])
  return <ChosenChip value={choose}><ScrollView ref={row} onLayout={event => { width.current = event.nativeEvent.layout.width; reveal() }} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" {...rest}
    style={[{ flexGrow: 0, flexShrink: 1, maxWidth: '100%' }, style]} contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap }}>{children}</ScrollView></ChosenChip>
}

/** `icon` is drawn in place of the label, which then names the chip for assistive technology. */
export function Chip({ label, icon, selected, ink, onPress, ...rest }: { label: string; icon?: string; selected: boolean; ink: Ink; onPress(): void } & Omit<React.ComponentProps<typeof Pressable>, 'style' | 'children' | 'onPress'>) {
  const chip = chipStyle(ink, selected)
  const choose = useContext(ChosenChip)
  return <Pressable {...(icon ? { accessibilityLabel: label } : {})} {...rest} onLayout={selected && choose ? event => choose(event.nativeEvent.layout) : undefined} onPress={onPress} style={[chip.box, Platform.OS === 'web' && { cursor: 'pointer' }]}>{icon ? <Picture name={icon} required size={18} color={selected ? ink.background : ink.text} /> : <Text style={chip.label}>{label}</Text>}</Pressable>
}
