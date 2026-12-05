import React from 'react'
import type { DashboardProps } from './host'
import { Screen } from './Screen'
import { AllHomesScreen } from './calendar'
import { DocumentForm } from './DocumentForm'
import { InsightsScreen } from './insights/InsightsScreen'

export function Dashboard(props: DashboardProps) {
  if (props.screen === 'all_homes') return <AllHomesScreen {...props} />
  if (props.screen === 'insights') return <InsightsScreen {...props} />
  if (props.screen === 'form') return <DocumentForm host={props.host} colorScheme={props.colorScheme} endpoint={props.documentPath}
    close={async path => { if (!path) throw new Error('The form has no return route'); await props.host.openRoute({ to: path, presentation: 'page', replace: true }) }} />
  return props.screen === 'today' ? <Screen key={props.documentPath} {...props} /> : <Screen {...props} />
}
