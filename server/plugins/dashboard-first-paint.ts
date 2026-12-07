import { definePlugin } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'
import { DASHBOARD_PAYLOAD_ELEMENT, FIRST_PAINT_KEY, dashboardContextKey, type DashboardPayload } from '~/shared/dashboard-first-paint'
import { readDashboardAnswer } from '~/server/utils/dashboard-first-paint'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'
import { buildPostLoginUrl, isDashboardAppPath } from '~/shared/auth/return-target'

// Nuxt hints only the entry's own files on a page it does not render, so the dashboard page's chunks would start downloading after the entry has run and
// routed. The HTML names them from the renderer's manifest so they download beside the entry.
let pagePreloads: Promise<string> | undefined
const readPagePreloads = () => pagePreloads ??= import('nuxt/precomputed').then(async ({ default: read }) => {
  const precomputed = typeof read === 'function' ? await read() : read
  if (!precomputed) throw new Error('The renderer has no precomputed client manifest')
  const { app } = useRuntimeConfig()
  const href = (file: string) => `${(app.cdnURL || app.baseURL).replace(/\/$/, '')}${app.buildAssetsDir}${file}`
  const entry = precomputed.dependencies[precomputed.entrypoints[0]!]!.preload
  const page = precomputed.dependencies['pages/dashboard/[...path].vue']!.preload
  return Object.entries(page).filter(([id]) => !(id in entry)).map(([, resource]) => resource.module
    ? `<link rel="modulepreload" crossorigin href="${href(resource.file)}">`
    : `<link rel="preload" as="${resource.resourceType}" crossorigin href="${href(resource.file)}">`).join('')
})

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
    if (!import.meta.dev) html.head.push(await readPagePreloads())
    const slug = dashboardOrganizationSlug(event.url.pathname)
    const payload: DashboardPayload = {
      // The site the dashboard is served by, which the app reads as its tenant (useTenantOrganization).
      state: { 'tenant-context': { organization: event.context.organization, previewAuthorized: event.context.previewAuthorized === true } },
      data: { ...answer.context && { [dashboardContextKey(slug)]: answer.context }, ...'paint' in answer && { [FIRST_PAINT_KEY]: answer.paint } },
    }
    html.bodyAppend.unshift(`<script type="application/json" id="${DASHBOARD_PAYLOAD_ELEMENT}">${JSON.stringify(payload).replace(/</g, '\\u003c')}</script>`)
  })
})
