import React, { useContext } from 'react'
import { View } from 'react-native'
import { SaveBar, SurfaceInset } from '../SaveBar'
import type { CatalogInk } from './ink'

export function SheetFooter({ children, save, progress, ink }: {
  children: React.ReactNode; save: React.ReactNode; progress?: React.ReactNode; ink: CatalogInk
}) {
  const inset = useContext(SurfaceInset)
  return <View style={{ flexShrink: 0, backgroundColor: ink.background }}>
    {progress}
    <View style={{ paddingHorizontal: inset }}><SaveBar ink={ink} save={save}>{children}</SaveBar></View>
  </View>
}
