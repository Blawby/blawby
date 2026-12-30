import React from 'react'
import { dashboardNavMarkup } from '../../../../shared/dashboard-web-nav'
import type { ShellNav as NativeNav } from './Nav'

export function ShellNav({ workspace, tabs, active, unread, todayWork, account, go, intent }: React.ComponentProps<typeof NativeNav>) {
  const anchor = (event: React.SyntheticEvent) => (event.target as Element).closest<HTMLAnchorElement>('a[href]')
  return <div data-dashboard-live-nav style={{ display: 'contents' }}
    onClick={event => {
      const link = anchor(event)
      if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      go(link.pathname + link.search)
    }}
    onMouseOver={event => { const link = anchor(event); if (link) intent(link.pathname + link.search) }}
    onPointerDown={event => { const link = anchor(event); if (link) intent(link.pathname + link.search) }}
    dangerouslySetInnerHTML={{ __html: dashboardNavMarkup(workspace, tabs, active, { unread, todayWork }, account, true) }}
  />
}
