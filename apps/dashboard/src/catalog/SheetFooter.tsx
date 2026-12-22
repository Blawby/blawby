import React, { useContext } from 'react'
import { View } from 'react-native'
import { Text } from '../Typography'
import { Clock } from '../ScreenGlyphs'
import { SaveBar, SurfaceInset } from '../SaveBar'
import type { CatalogInk } from './ink'

/** A form's footer, under the setup's progress or, as Airbnb's, the line saying when guests are given what the form holds. */
export function SheetFooter({ children, save, progress, note, ink, fullWidth }: {
  children: React.ReactNode; save: React.ReactNode; progress?: React.ReactNode; note?: string; ink: CatalogInk; fullWidth?: boolean
}) {
  const inset = useContext(SurfaceInset)
  return <View style={{ flexShrink: 0, backgroundColor: ink.background }}>
    {progress}
    {note ? <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: inset, paddingTop: 12, paddingBottom: 16 }}>
      <View style={{ paddingTop: 2 }}><Clock size={16} color={ink.secondary} /></View>
      <Text style={{ flex: 1, color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{note}</Text>
    </View> : null}
    <View style={{ paddingHorizontal: inset }}><SaveBar ink={ink} save={save} fullWidth={fullWidth}>{children}</SaveBar></View>
  </View>
}
