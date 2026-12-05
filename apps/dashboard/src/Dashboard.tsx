import React from 'react'
import type { DashboardProps } from './host'
import { Screen } from './Screen'
import { AllHomesScreen } from './calendar'
import { InsightsScreen } from './insights/InsightsScreen'

export function Dashboard(props: DashboardProps) {
  if (props.screen === 'all_homes') return <AllHomesScreen {...props} />
  if (props.screen === 'insights') return <InsightsScreen {...props} />
  return props.screen === 'today' ? <Screen key={props.documentPath} {...props} /> : <Screen {...props} />
}
