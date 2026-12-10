import React, { useEffect, useMemo, useState } from 'react'
import { View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { CatalogScreen, parseCatalogScreenDocument } from '../catalog/CatalogScreen'
import type { DashboardProps } from '../host'
import { AllHomesScreen } from './AllHomesScreen'
import { PlacesScreen } from './PlacesScreen'

/**
 * A business calendar: its catalog document, and when the document names an inventory operation, the homes grid or the places grid it carries.
 * The document decides, so the controls and the grid are the ones the server composed. Its filters, search and month jumps change the document
 * while the reader works, so the one catalog screen stays mounted and reads each of them.
 */
export function BusinessCalendarScreen({ host, documentPath, route, colorScheme, initialDocument, revalidate, unreadable }: DashboardProps) {
  const [document, setDocument] = useState<CatalogScreenDocument | undefined>(() => initialDocument === undefined ? undefined : parseCatalogScreenDocument(initialDocument))
  const [failure, setFailure] = useState<{ message: string; retry: () => void }>()
  const operation = document?.business_calendar?.operation
  const homes = operation?.kind === 'inventory' && operation.mode === 'homes'
  // The pane's head is the calendar's: the homes grid draws its own header.
  const controls = useMemo(() => ({ ...host, titled: undefined }), [host])
  useEffect(() => {
    if (document) host.titled?.({ title: document.title, lead: document.lead, back_to: document.back_to, back_style: document.back_style, header_actions: document.header_actions, palette: document.palette, owns_header: homes })
  }, [host, document?.title, document?.lead, document?.back_to, document?.back_style, document?.header_actions, document?.palette, homes])
  return <View style={{ flex: 1, minHeight: 0 }}>
    <View style={homes ? { display: 'none' } : operation ? undefined : { flex: 1, minHeight: 0 }}>
      <CatalogScreen host={controls} endpoint={documentPath} route={route} colorScheme={colorScheme} initialDocument={initialDocument} revalidate={revalidate} unreadable={unreadable} read={setDocument} failed={setFailure} headless={!host.titled} />
    </View>
    {homes ? <AllHomesScreen host={host} documentPath={operation.endpoint} scope={operation.scope} failure={failure} route={route} colorScheme={colorScheme}
      views={document?.filters ? { choices: document.filters, active: document.active_filter } : undefined} />
      : operation?.kind === 'inventory' && operation.places ? <View style={{ flex: 1, minHeight: 0 }}><PlacesScreen host={host} endpoint={operation.endpoint} config={operation.places} colorScheme={colorScheme} /></View> : null}
  </View>
}
