import React, { useContext } from 'react'
import { View } from 'react-native'
import { Text } from '../Typography'
import { Clock } from '../ScreenGlyphs'
import { SaveBar, SurfaceInset } from '../SaveBar'
import type { CatalogInk } from './ink'

/** A form's footer, under the setup's progress or, as Airbnb's, the line saying when guests are given what the form holds. Text near its limit is counted here, so the count's arrival never moves the text. */
export function SheetFooter({ children, save, progress, note, blocked, refused, count, ink, fullWidth }: {
  children: React.ReactNode; save: React.ReactNode; progress?: React.ReactNode; note?: string
  /** Why the save waits. */
  blocked?: string
  /** Why the save was refused, over the button that was pressed. */
  refused?: string; count?: { label: string; over: boolean }; ink: CatalogInk; fullWidth?: boolean
}) {
  const inset = useContext(SurfaceInset)
  return <View style={{ flexShrink: 0, backgroundColor: ink.background }}>
    {progress}
    {blocked ? <Text style={{ paddingHorizontal: inset, paddingVertical: 12, color: ink.secondary, fontSize: 13, lineHeight: 20 }}>{blocked}</Text> : null}
    {refused ? <Text accessibilityRole="alert" style={{ paddingHorizontal: inset, paddingVertical: 12, color: ink.accent, fontSize: 14, lineHeight: 20 }}>{refused}</Text> : null}
    {note || count ? <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: inset, paddingTop: 12, paddingBottom: 16 }}>
      {note ? <View style={{ paddingTop: 2 }}><Clock size={16} color={ink.secondary} /></View> : null}
      <Text style={{ flex: 1, color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{note}</Text>
      {count ? <Text style={{ maxWidth: '40%', textAlign: 'right', color: count.over ? ink.accent : ink.secondary, fontSize: 14, lineHeight: 20 }}>{count.label}</Text> : null}
    </View> : null}
    <View style={{ paddingHorizontal: inset }}><SaveBar ink={ink} save={save} fullWidth={fullWidth}>{children}</SaveBar></View>
  </View>
}
