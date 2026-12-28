import React from 'react'
import { Platform } from 'react-native'
import type { DashboardProps } from './host'
import { Screen } from './Screen'
import { AllHomesScreen } from './calendar'
import { InsightsScreen } from './insights/InsightsScreen'

export function Dashboard(props: DashboardProps) {
  if (props.screen === 'all_homes') return <AllHomesScreen {...props} />
  if (props.screen === 'insights') return <InsightsScreen {...props} />
  const today = props.screen === 'today'
  // The web workspace page owns the screen key, including the scope of live search.
  const webWorkspaceToday = today && Platform.OS === 'web'
    && new URL(props.documentPath, props.host.apiBaseUrl).pathname === '/api/dashboard/today'
  return <Screen key={today && !webWorkspaceToday ? props.documentPath : undefined} {...props} />
}
