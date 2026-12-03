import React from 'react'
import { createRoot } from 'react-dom/client'
import { Dashboard } from './Dashboard'
import type { DashboardProps } from './host'

export function mountDashboard(element: HTMLElement, props: DashboardProps) {
  const root = createRoot(element)
  root.render(<Dashboard {...props} />)
  return () => root.unmount()
}
