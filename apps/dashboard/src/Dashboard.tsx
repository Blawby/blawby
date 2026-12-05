import React from 'react'
import type { DashboardProps } from './host'
import { Screen } from './Screen'
import { AllHomesScreen } from './calendar'
import { DocumentForm } from './DocumentForm'
import { InsightsScreen } from './insights/InsightsScreen'

export function Dashboard(props: DashboardProps) {
  if (props.screen === 'all_homes') return <AllHomesScreen {...props} />
  if (props.screen === 'insights') return <InsightsScreen {...props} />
  // A form that did not load names no return route; closing it goes up one level from the page that opened it.
  if (props.screen === 'form') return <DocumentForm key={props.documentPath} host={props.host} colorScheme={props.colorScheme} endpoint={props.documentPath}
    close={async path => { await props.host.openRoute({ to: path ?? (props.route ?? '').split('?')[0]!.replace(/\/[^/]+$/, ''), presentation: 'page', replace: true }); props.host.closed?.() }} />
  return props.screen === 'today' ? <Screen key={props.documentPath} {...props} /> : <Screen {...props} />
}
