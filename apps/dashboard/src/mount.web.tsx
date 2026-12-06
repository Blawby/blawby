import React, { useEffect } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { DashboardShell } from './shell/Shell'
import type { ShellProps } from './host'

function HydratingShell({ props, mounted }: { props: ShellProps; mounted: () => void }) {
  useEffect(mounted, [mounted])
  return <DashboardShell {...props} />
}

/** `hydrated` runs once React has committed the server markup: until then the page's inputs belong to the server DOM, which hydration replaces. */
export function createDashboardRoot(element: HTMLElement, initial?: ShellProps, hydrated?: () => void) {
  if (!initial) {
    const root = createRoot(element)
    return {
      render(props: ShellProps) { root.render(<DashboardShell {...props} />) },
      unmount() { root.unmount() },
    }
  }
  let hydrating = true
  let queued: ShellProps | undefined
  // Rendering a second root update before React has hydrated replaces the server DOM.
  const mounted = () => {
    if (!hydrating) return
    hydrating = false
    hydrated?.()
    if (queued) root.render(<HydratingShell props={queued} mounted={mounted} />)
  }
  const root = hydrateRoot(element, <HydratingShell props={initial} mounted={mounted} />)
  return {
    render(props: ShellProps) {
      if (hydrating) queued = props
      else root.render(<HydratingShell props={props} mounted={mounted} />)
    },
    unmount() { root.unmount() },
  }
}
