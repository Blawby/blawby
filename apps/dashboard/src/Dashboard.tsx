import React from 'react'
import type { DashboardProps } from './host'
import { Today } from './Today'
import { AllHomesScreen } from './calendar'

export function Dashboard(props: DashboardProps) {
  return props.screen === 'all_homes' ? <AllHomesScreen {...props} /> : <Today key={props.documentPath} {...props} />
}
