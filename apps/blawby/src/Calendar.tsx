import React, { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import type { DashboardHost } from '@blawby/dashboard/host'
import { isCatalogScreenDocument, type CatalogScreenDocument } from '../../../shared/catalog-screen'
import { Screen } from './Screen'

/**
 * A business calendar: its catalog document, and when the document names an inventory operation, the homes grid or the places grid it carries.
 * The document decides, as it does on the web, so the controls and the grid are the ones the server composed.
 */
export function Calendar({ host, documentPath, route }: { host: DashboardHost; documentPath: string; route: string }) {
  const [document, setDocument] = useState<{ path: string; value: CatalogScreenDocument }>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    host.request(documentPath).then(value => {
      if (!current) return
      if (!isCatalogScreenDocument(value)) throw new Error('The calendar could not be read.')
      setDocument({ path: documentPath, value })
    }).catch((cause: Error) => { if (current) setError(cause.message) })
    return () => { current = false }
  }, [host, documentPath])
  if (error) return <Text accessibilityRole="alert">{error}</Text>
  const operation = document?.path === documentPath ? document.value.business_calendar?.operation : undefined
  if (operation?.kind === 'inventory' && operation.mode === 'homes') return <Screen host={host} screen="all_homes" documentPath={operation.endpoint} route={route} />
  if (operation?.kind === 'inventory') return <View style={{ flex: 1 }}>
    <View style={{ maxHeight: '45%' }}><Screen host={host} screen="catalog" documentPath={documentPath} route={route} initialDocument={document!.value} /></View>
    <View style={{ flex: 1 }}><Screen host={host} screen="places" documentPath={documentPath} route={route} /></View>
  </View>
  return <Screen host={host} screen="catalog" documentPath={documentPath} route={route} initialDocument={document?.path === documentPath ? document.value : undefined} />
}
