import React, { Suspense, useEffect, useMemo } from 'react'
import { useColorScheme, View } from 'react-native'
import { calendarHomesOperation } from '../../../../shared/dashboard-first-paint'
import { CatalogReadPlaceholder } from '../catalog/CatalogReadPlaceholder'
import { useCatalogDocument } from '../catalog/useCatalogDocument'
import type { DashboardProps } from '../host'
import { AllHomesScreen, CatalogDocumentView } from '../screens'
import { PlacesScreen } from './PlacesScreen'

/** The Calendar owns one document read across all its views. All Homes draws the scope and first window that document already carries. */
export function BusinessCalendarScreen({ host, documentPath, route, colorScheme, initialDocument, revalidate, unreadable }: DashboardProps) {
  const reading = useCatalogDocument({ host, endpoint: documentPath, initialDocument, revalidate, unreadable })
  const document = reading.raw
  const operation = document?.business_calendar?.operation
  const homes = calendarHomesOperation(document)
  const ownsHeader = Boolean(homes)
  const systemScheme = useColorScheme()
  const controls = useMemo(() => ({ ...host, titled: undefined }), [host])
  const failure = useMemo(() => reading.unread ? { message: reading.unread, retry: () => void reading.reload() } : undefined, [reading.unread, reading.reload])
  useEffect(() => {
    if (document) host.titled?.({ title: document.title, lead: document.lead, back_to: document.back_to, back_style: document.back_style, header_actions: document.header_actions, palette: document.palette, owns_header: ownsHeader })
  }, [host, document?.title, document?.lead, document?.back_to, document?.back_style, document?.header_actions, document?.palette, ownsHeader])
  const placeholder = <CatalogReadPlaceholder unread={reading.unread} unreadable={unreadable} retry={() => void reading.reload()} scheme={colorScheme ?? systemScheme} origin={host.apiBaseUrl} />

  return <View style={{ flex: 1, minHeight: 0 }}>
    {!document ? placeholder : homes?.scope != null ? null : <View style={homes ? { display: 'none' } : operation ? undefined : { flex: 1, minHeight: 0 }}>
      <Suspense fallback={placeholder}><CatalogDocumentView host={controls} endpoint={documentPath} route={route} colorScheme={colorScheme} document={reading} unreadable={unreadable} headless={!host.titled} /></Suspense>
    </View>}
    {homes ? <Suspense fallback={placeholder}>
      <AllHomesScreen host={host} documentPath={homes.endpoint} scope={homes.scope} failure={failure} route={route} colorScheme={colorScheme}
        views={document?.filters ? { choices: document.filters, active: document.active_filter } : undefined} />
    </Suspense>
      : operation?.kind === 'inventory' && operation.places ? <View style={{ flex: 1, minHeight: 0 }}><PlacesScreen host={host} endpoint={operation.endpoint} config={operation.places} colorScheme={colorScheme} /></View> : null}
  </View>
}
