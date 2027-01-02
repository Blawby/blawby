import React, { createContext, useContext, useSyncExternalStore } from 'react'
import { Platform, Pressable, View, type DimensionValue, type ViewStyle } from 'react-native'
import { Text } from './Typography'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'

type Ink = DashboardPresentation['light']

/** The side padding of the surface a screen is drawn in: a form's footer reaches past it, so its rule runs edge to edge. On the web the shell's is the
 * page's CSS value for the width. */
export const SurfaceInset = createContext<DimensionValue>(0)
export const SurfaceBack = createContext<React.ReactNode>(null)
/** What a screen puts on its pane's header row beside Back. The pane draws the row from its first frame, so Back is one element while the screen is
 * read; publishing redraws the row's content alone, never the screen that published it. */
export function createHeaderContent() {
  let node: React.ReactNode = null
  const listeners = new Set<() => void>()
  return { read: () => node, set(next: React.ReactNode) { node = next; for (const listener of listeners) listener() },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } } }
}
export const SurfaceHeader = createContext<ReturnType<typeof createHeaderContent> | null>(null)
export function HeaderContent({ content }: { content: ReturnType<typeof createHeaderContent> }) {
  return useSyncExternalStore(content.subscribe, content.read, content.read)
}
/** The path of an interactive pane, absent while the pane is hidden or covered. */
export const SurfacePath = createContext<string | undefined>(undefined)
/** A sheet as tall as its content: the styles its screen's column and scroll take, where the pane is that sheet. */
export const SurfaceFit = createContext<{ column: ViewStyle; scroll: ViewStyle } | undefined>(undefined)

/**
 * A form's footer: its text steps (Cancel, Back) at the start and its one filled step at the end, kept in view at the foot of the page while the form scrolls.
 * `fullWidth`, where the form's document asks for it, gives the filled step the whole footer.
 */
export function SaveBar({ ink, sticky, children, save, fullWidth }: { ink: Ink; sticky?: boolean; children?: React.ReactNode; save: React.ReactNode; fullWidth?: boolean }) {
  const inset = useContext(SurfaceInset)
  return <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginTop: 'auto', marginHorizontal: typeof inset === 'number' ? -inset : `calc(-1 * (${inset}))` as DimensionValue, paddingHorizontal: inset, paddingVertical: 12, borderTopWidth: 1, borderTopColor: ink.border, backgroundColor: ink.background,
    ...(sticky && Platform.OS === 'web' ? { position: 'sticky' as never, bottom: 0, zIndex: 1 } : {}) }}>
    {fullWidth ? <View style={{ flex: 1 }}>{save}</View> : <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1, alignItems: 'center', columnGap: 16 }}>{children}</View>
      {save}
    </>}
  </View>
}

/** A step of the footer that reads as text. */
export function TextStep({ ink, label, onPress, disabled, testID }: { ink: Ink; label: string; onPress(): void; disabled?: boolean; testID?: string }) {
  return <Pressable testID={testID} accessibilityRole="button" disabled={disabled} onPress={onPress} style={{ paddingVertical: 12 }}>
    <Text style={{ color: disabled ? ink.disabled : ink.text, fontSize: 16, lineHeight: 24, fontWeight: '600' as const }}>{label}</Text></Pressable>
}
