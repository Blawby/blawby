import React, { useEffect } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { Dashboard } from './Dashboard'
import type { DashboardProps } from './host'

function HydratingDashboard({ props, mounted }: { props: DashboardProps; mounted: () => void }) {
  useEffect(mounted, [mounted])
  return <Dashboard {...props} />
}

/** `hydrated` runs once React has committed the server markup: until then the page's inputs belong to the server DOM, which hydration replaces. */
export function createDashboardRoot(element: HTMLElement, initial?: DashboardProps, hydrated?: () => void) {
  if (!initial) {
    const root = createRoot(element)
    return {
      render(props: DashboardProps) { root.render(<Dashboard {...props} />) },
      unmount() { root.unmount() },
    }
  }
  let hydrating = true
  let queued: DashboardProps | undefined
  // Rendering a second root update before React has hydrated replaces the server DOM.
  const mounted = () => {
    if (!hydrating) return
    hydrating = false
    hydrated?.()
    if (queued) root.render(<HydratingDashboard props={queued} mounted={mounted} />)
  }
  const root = hydrateRoot(element, <HydratingDashboard props={initial} mounted={mounted} />)
  return {
    render(props: DashboardProps) {
      if (hydrating) queued = props
      else root.render(<HydratingDashboard props={props} mounted={mounted} />)
    },
    unmount() { root.unmount() },
  }
}
