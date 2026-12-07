import { definePlugin } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'
import { DASHBOARD_PAYLOAD_ELEMENT, DASHBOARD_STYLESHEET, FIRST_PAINT_KEY, dashboardContextKey, type DashboardPayload } from '~/shared/dashboard-first-paint'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'
import { buildPostLoginUrl, isDashboardAppPath } from '~/shared/auth/return-target'

// Nuxt hints only the entry's own files on a page it does not render, and nothing the entry imports dynamically: the dashboard page's chunks and the
// reader's language catalog would start downloading after the entry has run. The HTML names them from the renderer's manifest so they download beside it.
const loadManifest = () => import('nuxt/precomputed').then(async ({ default: read }) => {
  const precomputed = typeof read === 'function' ? await read() : read
  if (!precomputed) throw new Error('The renderer has no precomputed client manifest')
  return precomputed
})
let manifest: ReturnType<typeof loadManifest> | undefined
const readManifest = () => manifest ??= loadManifest()
async function preloads(ids: string[]): Promise<string> {
  const precomputed = await readManifest()
  const { app } = useRuntimeConfig()
  const href = (file: string) => `${(app.cdnURL || app.baseURL).replace(/\/$/, '')}${app.buildAssetsDir}${file}`
  const entry = precomputed.dependencies[precomputed.entrypoints[0]!]!.preload
  const files = new Map<string, string>()
  for (const id of ids) {
    const dependencies = precomputed.dependencies[id]
    if (!dependencies) throw new Error(`The client manifest has no ${id}`)
    for (const [key, resource] of Object.entries(dependencies.preload)) if (!(key in entry)) files.set(key, resource.module
      ? `<link rel="modulepreload" crossorigin href="${href(resource.file)}">`
      : `<link rel="preload" as="${resource.resourceType}" crossorigin href="${href(resource.file)}">`)
  }
  return [...files.values()].join('')
}
// English is part of the entry; every other language is its own chunk (shared/platform-catalogs.browser.ts).
const catalogChunk = (locale: string) => locale === 'en' ? [] : [`i18n/catalogs/${locale}.json`]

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
    if (!path.startsWith('/dashboard/')) {
      // A server-rendered page's language is the one the i18n plugin rendered it in.
      const locale = event.context.application_locale as string | undefined
      if (!import.meta.dev && locale && locale !== 'en') html.head.push(await preloads(catalogChunk(locale)))
      return
    }
    // The screen readers load with the first dashboard page rather than in every isolate's startup.
    const [{ readDashboardAnswer }, { applicationLocale }] = await Promise.all([import('~/server/utils/dashboard-first-paint'), import('~/server/utils/localization')])
    const answer = await readDashboardAnswer(event)
    if ('redirect' in answer) {
      event.res.status = 302
      event.res.headers.set('location', answer.redirect)
      return
    }
    if ('notFound' in answer) event.res.status = 404
    // The layout's stylesheet is declared by its setup, which runs only once the entry has; the HTML links it so it downloads beside the entry.
    if (!import.meta.dev) html.head.push(`<link rel="stylesheet" href="${DASHBOARD_STYLESHEET}">`, await preloads(['pages/dashboard/[...path].vue', ...catalogChunk(applicationLocale(event))]))
    const slug = dashboardOrganizationSlug(event.url.pathname)
    const payload: DashboardPayload = {
      // The site the dashboard is served by, which the app reads as its tenant (useTenantOrganization).
      state: { 'tenant-context': { organization: event.context.organization, previewAuthorized: event.context.previewAuthorized === true } },
      data: { ...answer.context && { [dashboardContextKey(slug)]: answer.context }, ...'paint' in answer && { [FIRST_PAINT_KEY]: answer.paint } },
    }
    html.bodyAppend.unshift(`<script type="application/json" id="${DASHBOARD_PAYLOAD_ELEMENT}">${JSON.stringify(payload).replace(/</g, '\\u003c')}</script>`)
  })
})
