import React from 'react'
import type { DashboardProps } from './host'
import { Screen } from './Screen'
import { AllHomesScreen, PlacesScreen } from './calendar'
import { BusinessCalendarScreen } from './calendar/BusinessCalendarScreen'
import { DocumentForm } from './DocumentForm'
import { CatalogScreen } from './catalog/CatalogScreen'
import { InsightsScreen } from './insights/InsightsScreen'
import { AgreementPrepareScreen } from './agreement/PrepareScreen'
import { SearchScreen } from './SearchScreen'
import { PreviewScreen } from './PreviewScreen'
import { AgreementSignScreen } from './agreement/SignScreen'

// A calendar's filters, search and month jumps change its document while the reader types, so they keep one screen mounted.
const catalogKey = (documentPath: string) => documentPath.startsWith('/api/dashboard/bookings/calendar?') ? '/api/dashboard/bookings/calendar' : documentPath

export function Dashboard(props: DashboardProps) {
  if (props.screen === 'all_homes') return <AllHomesScreen {...props} />
  if (props.screen === 'places') return <PlacesScreen host={props.host} documentPath={props.documentPath} colorScheme={props.colorScheme} />
  if (props.screen === 'business_calendar') return <BusinessCalendarScreen {...props} />
  if (props.screen === 'insights') return <InsightsScreen {...props} />
  if (props.screen === 'search') return <SearchScreen key={props.documentPath} {...props} />
  if (props.screen === 'preview') return <PreviewScreen {...props} />
  if (props.screen === 'agreement_prepare') return <AgreementPrepareScreen key={props.documentPath} {...props} />
  if (props.screen === 'agreement_sign') return <AgreementSignScreen key={props.documentPath} {...props} />
  if (props.screen === 'catalog') return <CatalogScreen key={catalogKey(props.documentPath)} host={props.host} colorScheme={props.colorScheme} endpoint={props.documentPath} route={props.route} initialDocument={props.initialDocument} revalidate={props.revalidate} unreadable={props.unreadable} />
  // A form that did not load names no return route; closing it goes up one level from the page that opened it.
  if (props.screen === 'form') return <DocumentForm key={props.documentPath} host={props.host} colorScheme={props.colorScheme} endpoint={props.documentPath}
    close={async path => { await props.host.openRoute({ to: path ?? (props.route ?? '').split('?')[0]!.replace(/\/[^/]+$/, ''), presentation: 'page', replace: true }); props.host.closed?.() }} />
  return props.screen === 'today' ? <Screen key={props.documentPath} {...props} /> : <Screen {...props} />
}
