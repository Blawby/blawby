import React, { Suspense, useEffect } from 'react'
import { settleRouteDraft, type DashboardProps } from './host'
import { AgreementPrepareScreen, AgreementSignScreen, AllHomesScreen, BusinessCalendarScreen, CatalogScreen, FormSheet, InsightsScreen, PreviewScreen, Screen, SearchScreen } from './screens'

// Calendar filters and report periods keep the current screen's interactions while its document changes.
function catalogKey(documentPath: string) {
  if (documentPath.startsWith('/api/dashboard/bookings/calendar?')) return '/api/dashboard/bookings/calendar'
  const [path, search] = documentPath.split('?')
  if (path !== '/api/dashboard/catalog') return documentPath
  const query = new URLSearchParams(search)
  const leaf = query.get('leaf')
  if (query.get('view') === 'earnings' && (leaf === 'performance' || leaf === 'booking-value')) {
    return `${path}:${query.get('org')}:${leaf}`
  }
  return documentPath
}

/** A screen by its kind. The browser downloads each screen's code the first time it draws it, and draws nothing in its place until then. */
export function Dashboard(props: DashboardProps) {
  useEffect(() => settleRouteDraft(props.route), [props.route])
  return <Suspense fallback={null}><ScreenOf {...props} /></Suspense>
}

function ScreenOf(props: DashboardProps) {
  if (props.screen === 'all_homes') return <AllHomesScreen {...props} />
  if (props.screen === 'business_calendar') return <BusinessCalendarScreen {...props} />
  if (props.screen === 'insights') return <InsightsScreen {...props} />
  if (props.screen === 'search') return <SearchScreen key={props.documentPath} {...props} />
  if (props.screen === 'preview') return <PreviewScreen {...props} />
  if (props.screen === 'agreement_prepare') return <AgreementPrepareScreen key={props.documentPath} {...props} />
  if (props.screen === 'agreement_sign') return <AgreementSignScreen key={props.documentPath} {...props} />
  if (props.screen === 'catalog') return <CatalogScreen key={catalogKey(props.documentPath)} host={props.host} colorScheme={props.colorScheme} endpoint={props.documentPath} route={props.route} initialDocument={props.initialDocument} revalidate={props.revalidate} unreadable={props.unreadable} />
  // A form that did not load names no return route; closing it goes up one level from the page that opened it.
  if (props.screen === 'form') return <FormSheet key={props.documentPath} host={props.host} colorScheme={props.colorScheme} endpoint={props.documentPath}
    close={async path => { await props.host.openRoute({ to: path ?? (props.route ?? '').split('?')[0]!.replace(/\/[^/]+$/, ''), presentation: 'page', replace: true }); props.host.closed?.() }} />
  return props.screen === 'today' ? <Screen key={props.documentPath} {...props} /> : <Screen {...props} />
}
