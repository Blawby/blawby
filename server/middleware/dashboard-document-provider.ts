import { accountScreenView } from '~/shared/account-screen'
import { readAccountScreen, readAccountScreens } from '~/server/utils/account-screen'
import { readDashboardAccount, readDashboardSession } from '~/server/utils/dashboard-context'
import { readInboxScreen } from '~/server/utils/inbox-screen'
import { readThreadScreen } from '~/server/utils/thread-screen'
import { defineHandler } from 'nitro'
import { setHeader } from 'nitro/h3'
import { readDashboardCatalogDocument } from '~/server/utils/dashboard-catalog'
import { readBusinessCalendar } from '~/server/utils/business-calendar'
import { loadDashboardContext } from '~/server/utils/dashboard-context-service'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'
import { readDashboardTodayDocument } from '~/server/utils/dashboard-today'
import { oncePerRequest } from '~/server/utils/request-scope'
import { applicationLocale } from '~/server/utils/localization'
import { personalWorkspace } from '~/server/utils/workspace-description'

export default defineHandler(event => {
  if (!event.url.pathname.startsWith('/dashboard/')) return
  const routeSegments = event.url.pathname.split('/')
  const accountViews = routeSegments.flatMap((_, index) => {
    const view = accountScreenView(routeSegments.slice(0, index + 1).join('/'))
    return view ? [view] : []
  })
  event.context.dashboardDocumentProvider = {
    accountScreen: (path: string) => {
      const view = accountScreenView(path)
      if (!view) return undefined
      setHeader(event, 'cache-control', 'private, no-store')
      return oncePerRequest(event, `account-screen:${path}`, async () => {
        if (!accountViews.includes(view)) return finalizeRequestMetrics(event, 'account-screen-ssr', await readAccountScreen(event, view))
        const documents = await oncePerRequest(event, 'account-route-screens', () => readAccountScreens(event, accountViews))
        const document = documents.get(view)!
        if (document.status === 'rejected') throw document.reason
        return finalizeRequestMetrics(event, 'account-screen-ssr', document.value)
      })
    },
    account: () => oncePerRequest(event, 'dashboard-account', () => readDashboardAccount(event)),
    session: () => readDashboardSession(event),
    personalWorkspace: () => personalWorkspace(applicationLocale(event)),
    context: (orgSlug: string) => oncePerRequest(event, `dashboard-context:${orgSlug}`, async () => {
      setHeader(event, 'cache-control', 'private, no-store')
      return finalizeRequestMetrics(event, 'dashboard-context-ssr', await loadDashboardContext(event, { orgSlug }))
    }),
    catalog: (orgSlug: string, query?: Record<string, unknown>) => oncePerRequest(event, `dashboard-catalog:${orgSlug}:${JSON.stringify(query)}`, async () => {
      setHeader(event, 'cache-control', 'private, no-store')
      return finalizeRequestMetrics(event, 'dashboard-catalog-ssr', await readDashboardCatalogDocument(event, orgSlug, query))
    }),
    today: (orgSlug: string) => readDashboardTodayDocument(event, orgSlug),
    inbox: (query: Record<string, string>) => oncePerRequest(event, `dashboard-inbox:${JSON.stringify(query)}`, async () => {
      setHeader(event, 'cache-control', 'private, no-store')
      return finalizeRequestMetrics(event, 'messages-screen-ssr', await readInboxScreen(event, query))
    }),
    thread: (conversationId: string, query: Record<string, string>) => oncePerRequest(event, `dashboard-thread:${conversationId}:${JSON.stringify(query)}`, async () => {
      setHeader(event, 'cache-control', 'private, no-store')
      return finalizeRequestMetrics(event, 'thread-screen-ssr', await readThreadScreen(event, conversationId, new URLSearchParams(query)))
    }),
    calendar: (path: string) => oncePerRequest(event, `dashboard-calendar:${path}`, async () => {
      setHeader(event, 'cache-control', 'private, no-store')
      return finalizeRequestMetrics(event, 'dashboard-calendar-ssr', await readBusinessCalendar(event, path))
    }),
  }
})
