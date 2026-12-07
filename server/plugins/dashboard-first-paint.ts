import { definePlugin } from 'nitro'
import { DASHBOARD_PAYLOAD_ELEMENT, FIRST_PAINT_KEY, dashboardContextKey } from '~/shared/dashboard-first-paint'
import { readDashboardAnswer } from '~/server/utils/dashboard-first-paint'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'

/**
 * A dashboard page is the browser's to draw (`ssr: false` in nuxt.config): its HTML carries what the server read for it as Nuxt payload data, and the
 * browser draws from that without a request. The status is the URL's: another address redirects, an address that is no screen is not found.
 */
export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('render:html', async (html, { event }) => {
    if (!event.url.pathname.startsWith('/dashboard/')) return
    const answer = await readDashboardAnswer(event)
    if ('redirect' in answer) {
      event.res.status = 302
      event.res.headers.set('location', answer.redirect)
      return
    }
    if ('notFound' in answer) event.res.status = 404
    const slug = dashboardOrganizationSlug(event.url.pathname)
    const data = { ...answer.context && { [dashboardContextKey(slug)]: answer.context }, ...'paint' in answer && { [FIRST_PAINT_KEY]: answer.paint } }
    html.bodyAppend.unshift(`<script type="application/json" id="${DASHBOARD_PAYLOAD_ELEMENT}">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`)
  })
})
