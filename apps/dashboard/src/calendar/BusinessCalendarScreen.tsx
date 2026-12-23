import React, { Suspense, useEffect, useMemo } from 'react'
import { useColorScheme, View } from 'react-native'
import { hasHomeCalendarToday } from '../../../../shared/home-calendar-viewport'
import { calendarHomesOperation } from '../../../../shared/dashboard-first-paint'
import { SurfaceInset } from '../SaveBar'
import { useBreakpoints } from '../shell/breakpoints'
import { CatalogReadPlaceholder } from '../catalog/CatalogReadPlaceholder'
import { useCatalogDocument } from '../catalog/useCatalogDocument'
import type { DashboardProps } from '../host'
import { AllHomesScreen, CatalogDocumentView, PlacesScreen } from '../screens'

/** The Calendar owns one document read across all its views. All Homes draws the scope and first window that document already carries. */
export function BusinessCalendarScreen({ host, documentPath, route, colorScheme, initialDocument, served, revalidate, unreadable }: DashboardProps) {
  const reading = useCatalogDocument({ host, endpoint: documentPath, initialDocument, served, revalidate, unreadable })
  const document = reading.raw
  const inset = useBreakpoints().sm ? 24 : 12
  const operation = document?.business_calendar?.operation
  const homes = calendarHomesOperation(document)
  const editsNights = Boolean(document?.business_calendar?.night_selection)
  const { subscribeBeside } = host
  useEffect(() => editsNights ? subscribeBeside?.(() => { void reading.reload() }) : undefined, [editsNights, subscribeBeside, reading.reload])
  const ownsHeader = Boolean(homes || document?.business_calendar?.header)
  const systemScheme = useColorScheme()
  const controls = useMemo(() => ({ ...host, titled: undefined }), [host])
  const failure = useMemo(() => reading.unread ? { message: reading.unread, retry: () => void reading.reload() } : undefined, [reading.unread, reading.reload])
  useEffect(() => {
    if (document) host.titled?.({ title: document.title, lead: document.lead, back_to: document.back_to, back_style: document.back_style, header_actions: document.header_actions, palette: document.palette, owns_header: ownsHeader })
  }, [host, document?.title, document?.lead, document?.back_to, document?.back_style, document?.header_actions, document?.palette, ownsHeader])
  const scope = homes?.scope
  const invalidHomeDates = scope && (!scope.all_homes.today_by_timezone || scope.all_homes_window.homes.some(({ home }) =>
    !hasHomeCalendarToday(scope.all_homes.today_by_timezone, home.timezone)))
  const placeholder = <CatalogReadPlaceholder unread={invalidHomeDates ? scope.all_homes.labels.load_error : reading.unread} unreadable={unreadable} retry={() => void reading.reload()} scheme={colorScheme ?? systemScheme} origin={host.apiBaseUrl} />

  if (invalidHomeDates) return placeholder
  return <View style={{ flex: 1, minHeight: 0 }}>
    {!document ? placeholder : homes ? null : <View style={operation ? undefined : { flex: 1, minHeight: 0 }}>
      <SurfaceInset.Provider value={ownsHeader ? inset : 24}><Suspense fallback={placeholder}><CatalogDocumentView host={controls} endpoint={documentPath} route={route} colorScheme={colorScheme} document={reading} unreadable={unreadable} headless={ownsHeader || !host.titled} /></Suspense></SurfaceInset.Provider>
    </View>}
    {homes ? <Suspense fallback={placeholder}>
      <AllHomesScreen host={host} documentPath={homes.endpoint} scope={homes.scope} failure={failure} reload={reading.reload} route={route} colorScheme={colorScheme}
        filters={document?.business_calendar?.header ? { label: document.business_calendar.header.filters_label, location: document.business_calendar.location_filter } : undefined}
        views={document?.filters ? { choices: document.filters, active: document.active_filter } : undefined} />
    </Suspense>
      : operation?.kind === 'inventory' && operation.places ? <View style={{ flex: 1, minHeight: 0 }}>
        <Suspense fallback={placeholder}><PlacesScreen host={host} endpoint={operation.endpoint} config={operation.places} colorScheme={colorScheme} /></Suspense>
      </View> : null}
  </View>
}
