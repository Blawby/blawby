import React, { Suspense, useCallback, useEffect } from 'react'
import { useColorScheme } from 'react-native'
import { InkScheme } from './catalog/ink'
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
  const system = useColorScheme()
  return <InkScheme.Provider value={(props.colorScheme ?? system) === 'dark' ? 'dark' : 'light'}><Suspense fallback={null}><ScreenOf {...props} /></Suspense></InkScheme.Provider>
}

function ScreenOf(props: DashboardProps) {
  if (props.screen === 'all_homes') return <AllHomesScreen {...props} />
  if (props.screen === 'business_calendar') return <BusinessCalendarScreen {...props} />
  if (props.screen === 'insights') return <InsightsScreen {...props} />
  if (props.screen === 'search') return <SearchScreen key={props.documentPath} {...props} />
  if (props.screen === 'preview') return <PreviewScreen {...props} />
  if (props.screen === 'agreement_prepare') return <AgreementPrepareScreen key={props.documentPath} {...props} />
  if (props.screen === 'agreement_sign') return <AgreementSignScreen key={props.documentPath} {...props} />
  if (props.screen === 'catalog') return <CatalogScreen key={catalogKey(props.documentPath)} host={props.host} colorScheme={props.colorScheme} endpoint={props.documentPath} route={props.route} initialDocument={props.initialDocument} served={props.served} revalidate={props.revalidate} unreadable={props.unreadable} />
  if (props.screen === 'form') return <DashboardForm {...props} />
  return props.screen === 'today' ? <Screen key={props.documentPath} {...props} /> : <Screen {...props} />
}

function DashboardForm({ host, route, documentPath, colorScheme }: DashboardProps) {
  const parent = (route ?? '').split('?')[0]!.replace(/\/[^/]+$/, '')
  // A form that did not load names no return route; closing it goes up one level from the page that opened it.
  const close = useCallback(async (path?: string) => {
    await host.openRoute({ to: path ?? parent, presentation: 'page', replace: true })
    host.closed?.()
  }, [host, parent])
  return <FormSheet key={documentPath} host={host} colorScheme={colorScheme} endpoint={documentPath} close={close} />
}
