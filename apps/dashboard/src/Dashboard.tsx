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
  // The workspace page owns the web Tasks key so typing can update the document in place.
  const webTasks = today && Platform.OS === 'web'
    && new URL(props.documentPath, props.host.apiBaseUrl).searchParams.get('view') === 'tasks'
  return <Screen key={today && !webTasks ? props.documentPath : undefined} {...props} />
}
