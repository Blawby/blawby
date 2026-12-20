import React, { useContext } from 'react'
import { View } from 'react-native'
import { SaveBar, SurfaceInset } from '../SaveBar'
import type { CatalogInk } from './ink'

export function SheetFooter({ children, save, progress, ink, fullWidth }: {
  children: React.ReactNode; save: React.ReactNode; progress?: React.ReactNode; ink: CatalogInk; fullWidth?: boolean
}) {
  const inset = useContext(SurfaceInset)
  return <View style={{ flexShrink: 0, backgroundColor: ink.background }}>
    {progress}
    <View style={{ paddingHorizontal: inset }}><SaveBar ink={ink} save={save} fullWidth={fullWidth}>{children}</SaveBar></View>
  </View>
}
