import React, { createContext, useContext } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { fontStyle } from './fonts'

type Ink = DashboardPresentation['light']

/** The side padding of the surface a screen is drawn in: a form's footer reaches past it, so its rule runs edge to edge. */
export const SurfaceInset = createContext(0)
export const SurfaceBack = createContext<React.ReactNode>(null)
/** The surface is a sheet as tall as its content: a screen in it takes the height of what it draws rather than filling the sheet. */
export const SurfaceFit = createContext(false)

/** A form's footer: its text steps (Cancel, Back) at the start and its one filled step at the end, kept in view at the foot of the page while the form scrolls. */
export function SaveBar({ ink, sticky, children, save }: { ink: Ink; sticky?: boolean; children?: React.ReactNode; save: React.ReactNode }) {
  const inset = useContext(SurfaceInset)
  return <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginTop: 'auto', marginHorizontal: -inset, paddingHorizontal: inset, paddingVertical: 12, borderTopWidth: 1, borderTopColor: ink.border, backgroundColor: ink.background,
    ...(sticky && Platform.OS === 'web' ? { position: 'sticky' as never, bottom: 0, zIndex: 1 } : {}) }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1, alignItems: 'center', columnGap: 16 }}>{children}</View>
    {save}
  </View>
}

/** A step of the footer that reads as text. */
export function TextStep({ ink, label, onPress, disabled, testID }: { ink: Ink; label: string; onPress(): void; disabled?: boolean; testID?: string }) {
  return <Pressable testID={testID} accessibilityRole="button" disabled={disabled} onPress={onPress} style={{ paddingVertical: 12 }}>
    <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 600) }}>{label}</Text></Pressable>
}
