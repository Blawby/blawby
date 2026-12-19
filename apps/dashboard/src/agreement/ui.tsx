import React from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Text } from '../Typography'
import { useLink } from '../catalog/link'
import { dashboardButton, dashboardPresentation } from '../../../../shared/dashboard-presentation'

export type Ink = (typeof dashboardPresentation)['light']
/** A field drawn on the agreement's page is drawn on white paper in either mode: the light palette. */
export const paper = dashboardPresentation.light

/** A button: filled for the step that moves forward, outlined for the rest. A form's commit bar Save is Vue's xl button: 24 px either side of a 16/24 label, no border. A disabled button is drawn at Vue's 50%. */
export function Button({ ink, label, onPress, disabled, busy, primary, danger, commit, testID, to }: { ink: Ink; label: string; onPress(): void; disabled?: boolean; busy?: boolean; primary?: boolean
  /** Filled in the accent colour: a step that deletes, as Vue's error button. */
  danger?: boolean; commit?: boolean; testID?: string
  /** Where it goes: a link with its address on the web, `onPress` opening it. */
  to?: string }) {
  const link = useLink()
  // A filled button that can't be pressed yet takes the disabled fill and words, never a fade.
  const fill = (danger || primary) && disabled ? ink.disabled_fill : danger ? ink.accent : primary ? ink.text : undefined
  const words = disabled ? ink.disabled : danger ? ink.on_accent : fill ? ink.background : ink.text
  return <Pressable testID={testID} {...(to && !disabled && !busy ? link(to, onPress) : { accessibilityRole: 'button' as const, onPress })} accessibilityState={{ disabled: Boolean(disabled) || Boolean(busy) }} disabled={disabled || busy}
    style={{ minHeight: dashboardButton.min_height, borderRadius: dashboardButton.corner_radius, paddingHorizontal: commit ? 24 : dashboardButton.horizontal_padding, alignItems: 'center', justifyContent: 'center',
      backgroundColor: fill ?? 'transparent', borderWidth: commit ? 0 : 1, borderColor: fill ?? ink.border }}>
    {busy ? <ActivityIndicator color={words} /> : <Text style={{ color: words, fontSize: commit ? 16 : dashboardButton.label_size, ...commit && { lineHeight: 24 }, fontWeight: '500' as const }}>{label}</Text>}
  </Pressable>
}

/** A row that opens what changes the fact it shows. */
export function Card({ ink, title, summary, action, onPress, disabled, testID }: { ink: Ink; title: string; summary?: string; action?: string; onPress?(): void; disabled?: boolean; testID?: string }) {
  const body = <>
    <View style={{ flex: 1 }}>
      <Text style={{ color: ink.text, fontSize: 15, fontWeight: '600' }}>{title}</Text>
      {summary ? <Text numberOfLines={2} style={{ color: ink.secondary, fontSize: 14, marginTop: 4 }}>{summary}</Text> : null}
    </View>
    {action ? <Text style={{ color: ink.text, fontSize: 14, fontWeight: '600', textDecorationLine: 'underline' }}>{action}</Text> : null}
  </>
  const style = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 16, padding: dashboardPresentation.card_padding, borderRadius: dashboardPresentation.corner_radius, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.card }
  return onPress ? <Pressable testID={testID} accessibilityRole="button" disabled={disabled} onPress={onPress} style={style}>{body}</Pressable> : <View testID={testID} style={style}>{body}</View>
}

/** A failure the reader sees, in the server's words. */
export function Failure({ ink, message, dismiss, label }: { ink: Ink; message: string; dismiss?(): void; label?: string }) {
  return <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.accent }}>
    <Text style={{ flex: 1, color: ink.accent, fontSize: 14 }}>{message}</Text>
    {dismiss && label ? <Pressable accessibilityRole="button" onPress={dismiss}><Text style={{ color: ink.text, fontWeight: '600' }}>{label}</Text></Pressable> : null}
  </View>
}
