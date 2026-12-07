import React, { useEffect, useMemo, useState } from 'react'
import { View } from 'react-native'
import { catalogScreenDocumentSchema, type CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { CatalogScreen } from '../catalog/CatalogScreen'
import type { DashboardProps } from '../host'
import { AllHomesScreen } from './AllHomesScreen'
import { PlacesScreen } from './PlacesScreen'
import { useMounted } from '../mounted'

/**
 * A business calendar: its catalog document, and when the document names an inventory operation, the homes grid or the places grid it carries.
 * The document decides, so the controls and the grid are the ones the server composed. Its filters, search and month jumps change the document
 * while the reader works, so the one catalog screen stays mounted and reads each of them.
 */
export function BusinessCalendarScreen({ host, documentPath, route, colorScheme, initialDocument, unreadable }: DashboardProps) {
  const [document, setDocument] = useState<CatalogScreenDocument | undefined>(() => initialDocument === undefined ? undefined : catalogScreenDocumentSchema.parse(initialDocument))
  // The grids read the device and their own windows: they are drawn once the screen is on a device.
  const mounted = useMounted()
  const operation = document?.business_calendar?.operation
  const homes = operation?.kind === 'inventory' && operation.mode === 'homes'
  // The pane's head is the calendar's: the homes grid draws its own header.
  const controls = useMemo(() => ({ ...host, titled: undefined }), [host])
  useEffect(() => {
    if (document) host.titled?.({ title: document.title, lead: document.lead, back_to: document.back_to, header_action: document.header_action, palette: document.palette, owns_header: homes })
  }, [host, document?.title, document?.lead, document?.back_to, document?.header_action, document?.palette, homes])
  return <View style={{ flex: 1, minHeight: 0 }}>
    <View style={homes ? { display: 'none' } : operation ? undefined : { flex: 1, minHeight: 0 }}>
      <CatalogScreen host={controls} endpoint={documentPath} route={route} colorScheme={colorScheme} initialDocument={initialDocument} unreadable={unreadable} read={setDocument} />
    </View>
    {mounted && homes ? <AllHomesScreen host={host} documentPath={operation.endpoint} scope={operation.scope} route={route} colorScheme={colorScheme} />
      : mounted && operation?.kind === 'inventory' ? <View style={{ flex: 1, minHeight: 0 }}><PlacesScreen host={host} documentPath={documentPath} colorScheme={colorScheme} /></View> : null}
  </View>
}
