import React from 'react'
import { createRoot } from 'react-dom/client'
import { Dashboard } from './Dashboard'
import type { DashboardProps } from './host'

export function createDashboardRoot(element: HTMLElement) {
  const root = createRoot(element)
  return {
    render(props: DashboardProps) { root.render(<Dashboard {...props} />) },
    unmount() { root.unmount() },
  }
}
