import React, { createContext, useCallback, useContext, useEffect, useRef } from 'react'
import { Platform, Pressable, ScrollView, type LayoutChangeEvent, type TextStyle, type ViewStyle } from 'react-native'
import { Text } from './Typography'
import { dashboardFilterChip as filter, type DashboardPresentation } from '../../../shared/dashboard-presentation'
import { documentFont } from './fonts'
import { Picture } from './Picture'

type Ink = DashboardPresentation['light']

/** A filter chip, the one every screen draws: a grey pill with no edge, filled in the text colour when it is the chosen one. `tinted`, a detail to put in a message: filled in the tint its text there has, and never wider than what holds it. */
export function chipStyle(ink: Ink, selected: boolean, tinted = false): { box: ViewStyle; label: TextStyle } {
  return {
    box: { minHeight: filter.min_height, paddingHorizontal: filter.padding_x, borderRadius: filter.radius, maxWidth: tinted ? '100%' : undefined, alignItems: 'center', justifyContent: 'center',
      backgroundColor: selected ? ink.text : tinted ? ink.today_fill : ink.border },
    label: { color: selected ? ink.background : ink.text, fontSize: filter.font_size, lineHeight: filter.line_height, textAlign: 'center', ...documentFont(filter) },
  }
}

type Place = { x: number; width: number }
const ChosenChip = createContext<((place: Place) => void) | undefined>(undefined)

/** A row of chips: one line that scrolls sideways, never wraps, and keeps its chosen chip in view. On the web the scrollbar stays hidden; a wheel, a drag or the keyboard moves it. */
export function ChipRow({ children, gap = 8, style, ...rest }: React.ComponentProps<typeof ScrollView> & { gap?: number }) {
  const row = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const width = useRef(0)
  const offset = useRef(0)
  const chosen = useRef<Place>(undefined)
  const reveal = useCallback(() => {
    if (!width.current || !chosen.current) return
    const { x, width: wide } = chosen.current
    const least = x + wide - width.current
    if (offset.current < least || offset.current > x) row.current?.scrollTo({ x: Math.max(0, offset.current < least ? least : x), animated: false })
  }, [])
  const choose = useCallback((place: Place) => { chosen.current = place; reveal() }, [reveal])
  return <ChosenChip value={choose}><ScrollView ref={row} onLayout={event => { width.current = event.nativeEvent.layout.width; reveal() }} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
    scrollEventThrottle={16} onScroll={event => { offset.current = event.nativeEvent.contentOffset.x }} {...rest}
    style={[{ flexGrow: 0, flexShrink: 1, maxWidth: '100%' }, style]} contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap }}>{children}</ScrollView></ChosenChip>
}

/** Tells the row where a chip stands while it is the chosen one: the `onLayout` of the chip's own box. */
export function useChosenChip(selected: boolean) {
  const choose = useContext(ChosenChip)
  const place = useRef<Place>(undefined)
  useEffect(() => { if (selected && place.current) choose?.(place.current) }, [selected, choose])
  return choose && ((event: LayoutChangeEvent) => {
    place.current = event.nativeEvent.layout
    if (selected) choose(place.current)
  })
}

/** `icon` is drawn in place of the label, which then names the chip for assistive technology. */
export function Chip({ label, note, icon, selected, tinted, ink, onPress, ...rest }: { label: string; note?: string; icon?: string; selected: boolean; tinted?: boolean; ink: Ink; onPress(): void } & Omit<React.ComponentProps<typeof Pressable>, 'style' | 'children' | 'onPress'>) {
  const chip = chipStyle(ink, selected, tinted)
  const onLayout = useChosenChip(selected)
  return <Pressable {...(icon ? { accessibilityLabel: label } : {})} {...rest} onLayout={onLayout} onPress={onPress} style={[chip.box, Platform.OS === 'web' && { cursor: 'pointer' }, rest.disabled && { opacity: 0.4 }]}>{icon ? <Picture name={icon} required size={18} color={selected ? ink.background : ink.text} />
    : <Text style={chip.label}>{label}{note ? <Text style={{ color: selected ? ink.background : ink.secondary, fontWeight: '400' as const }}>{` · ${note}`}</Text> : null}</Text>}</Pressable>
}
