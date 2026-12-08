import React, { memo, Suspense } from 'react'
import type { DashboardProps } from './host'
import { AgreementPrepareScreen, AgreementSignScreen, AllHomesScreen, BusinessCalendarScreen, CatalogScreen, DocumentForm, InsightsScreen, PlacesScreen, PreviewScreen, Screen, SearchScreen } from './screens'

// A calendar's filters, search and month jumps change its document while the reader types, so they keep one screen mounted.
const catalogKey = (documentPath: string) => documentPath.startsWith('/api/dashboard/bookings/calendar?') ? '/api/dashboard/bookings/calendar' : documentPath

/**
 * A screen by its kind. The browser downloads each screen's code the first time it draws it, and draws nothing in its place until then. A pane's
 * screen draws again only when its own props change, not on every change to the panes beside it (a conversation's whole inbox stays as it is).
 */
export const Dashboard = memo(function Dashboard(props: DashboardProps) {
  return <Suspense fallback={null}><ScreenOf {...props} /></Suspense>
})

function ScreenOf(props: DashboardProps) {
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
