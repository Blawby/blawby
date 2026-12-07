import React from 'react'
import { createRoot } from 'react-dom/client'
import { DashboardShell } from './shell/Shell'
import type { ShellProps } from './host'

/** The browser's root of the dashboard shell. */
export function createDashboardRoot(element: HTMLElement) {
  const root = createRoot(element)
  return {
    render(props: ShellProps) { root.render(<DashboardShell {...props} />) },
    unmount() { root.unmount() },
  }
}
