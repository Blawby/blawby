import React, { createContext, useCallback, useContext, useEffect, useRef } from 'react'
import { Platform, Pressable, ScrollView, type LayoutChangeEvent } from 'react-native'
import { Text } from './Typography'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { filterChipStyle } from '../../../shared/dashboard-layout-presentation'
import { Picture } from './Picture'

type Ink = DashboardPresentation['light']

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
  const chip = filterChipStyle(ink, selected, tinted)
  const onLayout = useChosenChip(selected)
  return <Pressable {...(icon ? { accessibilityLabel: label } : {})} {...rest} onLayout={onLayout} onPress={onPress} style={[chip.box, Platform.OS === 'web' && { cursor: 'pointer' }, rest.disabled && { opacity: 0.4 }]}>{icon ? <Picture name={icon} required size={18} color={selected ? ink.background : ink.text} />
    : <Text style={chip.label}>{label}{note ? <Text style={{ color: selected ? ink.background : ink.secondary, fontWeight: '400' as const }}>{` · ${note}`}</Text> : null}</Text>}</Pressable>
}
