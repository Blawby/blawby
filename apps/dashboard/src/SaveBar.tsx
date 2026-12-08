import React from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { fontStyle } from './fonts'

type Ink = DashboardPresentation['light']

/** A form's footer: its text steps (Cancel, Back) at the start and its one filled step at the end, kept in view at the foot of the page while the form scrolls. */
export function SaveBar({ ink, sticky, children, save }: { ink: Ink; sticky?: boolean; children?: React.ReactNode; save: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginTop: 'auto', paddingVertical: 16, borderTopWidth: 1, borderTopColor: ink.border, backgroundColor: ink.background,
    ...(sticky && Platform.OS === 'web' ? { position: 'sticky' as never, bottom: 0, zIndex: 1 } : {}) }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>{children}</View>
    {save}
  </View>
}

/** A step of the footer that reads as text. */
export function TextStep({ ink, label, onPress, disabled, testID }: { ink: Ink; label: string; onPress(): void; disabled?: boolean; testID?: string }) {
  return <Pressable testID={testID} accessibilityRole="button" disabled={disabled} onPress={onPress} style={{ paddingVertical: 12 }}>
    <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 600) }}>{label}</Text></Pressable>
}
