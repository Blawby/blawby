import { definePlugin } from 'nitro'
import { DASHBOARD_PAYLOAD_ELEMENT, FIRST_PAINT_KEY, dashboardContextKey, type DashboardPayload } from '~/shared/dashboard-first-paint'
import { readDashboardAnswer } from '~/server/utils/dashboard-first-paint'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'
import { buildPostLoginUrl, isDashboardAppPath } from '~/shared/auth/return-target'

/**
 * A dashboard page is the browser's to draw (`ssr: false` in nuxt.config): its HTML carries what the server read for it as Nuxt state and payload
 * data, and the browser draws from that without a request. The status is the URL's: another address redirects, an address that is no screen is not found.
 */
export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('render:html', async (html, { event }) => {
    const path = event.url.pathname.replace(/\/+$/, '')
    // The addresses with no business of their own go through the authenticated entry router to the reader's, as their pages do on a client navigation.
    if (path === '/dashboard' || isDashboardAppPath(path)) {
      event.res.status = 302
      event.res.headers.set('location', buildPostLoginUrl(path === '/dashboard' ? {} : { redirect: `${event.url.pathname}${event.url.search}` }))
      return
    }
    if (!path.startsWith('/dashboard/')) return
    const answer = await readDashboardAnswer(event)
    if ('redirect' in answer) {
      event.res.status = 302
      event.res.headers.set('location', answer.redirect)
      return
    }
    if ('notFound' in answer) event.res.status = 404
    const slug = dashboardOrganizationSlug(event.url.pathname)
    const payload: DashboardPayload = {
      // The site the dashboard is served by, which the app reads as its tenant (useTenantOrganization).
      state: { 'tenant-context': { organization: event.context.organization, previewAuthorized: event.context.previewAuthorized === true } },
      data: { ...answer.context && { [dashboardContextKey(slug)]: answer.context }, ...'paint' in answer && { [FIRST_PAINT_KEY]: answer.paint } },
    }
    html.bodyAppend.unshift(`<script type="application/json" id="${DASHBOARD_PAYLOAD_ELEMENT}">${JSON.stringify(payload).replace(/</g, '\\u003c')}</script>`)
  })
})
