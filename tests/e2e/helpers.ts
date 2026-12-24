import { copyFile, mkdir } from 'node:fs/promises'
import { expect, test, type Frame, type Page, type Request, type Response, type TestInfo } from '@playwright/test'
import { isNonProductionHost } from '../../server/utils/tenant-hosts'
import { isDocumentOnlyPublicPath } from '../../shared/public-locale-routes'
import { splitLocalePrefix } from '../../utils/tenant-locale-path'
import { resolveDashboardLevels } from '../../shared/dashboard-route'
import type { DashboardPage } from '../../shared/dashboard-first-paint'
import { catalogScreenDocumentSchema, type CatalogScreenDocument } from '../../shared/catalog-screen'

interface ZarazConsentApi {
  APIReady: boolean
}

// Inject extra headers ONLY into requests targeting the tenant's base hostname.
// page.setExtraHTTPHeaders sends to ALL origins, triggering CORS preflights on
// cross-origin resources (R2 media CDN, analytics beacon) that don't allow
// x-preview-tenant — causing ERR_BLOCKED_BY_ORB and CORS failures.
export async function openTenantPage(page: Page, url: string, headers: Record<string, string>) {
  const { origin, hostname } = new URL(url)
  const usesZarazConsent = hostname !== '[::1]' && !isNonProductionHost(hostname)
  if (Object.keys(headers).length) {
    await page.route(`${origin}/**`, async (route) => {
      await route.continue({ headers: { ...route.request().headers(), ...headers } })
    })
  }

  const started = Date.now()
  const pending = new Set<Request>()
  let stage = 'navigation'
  let documentResponse: Record<string, unknown> | null = null
  const onRequest = (request: Request) => pending.add(request)
  const onFinished = (request: Request) => pending.delete(request)
  const onResponse = (response: Response) => {
    if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
      const headers = response.headers()
      documentResponse = {
        status: response.status(),
        requestId: headers['x-request-id'],
        rayId: headers['cf-ray'],
        d1Statements: headers['x-d1-query-count'] ?? null,
        d1DurationMs: headers['x-d1-duration-ms'] ?? null,
        serverDurationMs: headers['x-total-duration-ms'] ?? null,
      }
    }
  }
  const report = (event: string) => console.log('[e2e-navigation]', JSON.stringify({
    event, stage, path: new URL(url).pathname, hostname, durationMs: Date.now() - started,
    testTimeoutMs: test.info().timeout,
    documentResponse,
    pending: [...pending].map(request => {
      const resource = new URL(request.url())
      return { origin: resource.origin, path: resource.pathname, type: request.resourceType() }
    }),
  }))
  page.on('request', onRequest)
  page.on('requestfinished', onFinished)
  page.on('requestfailed', onFinished)
  page.on('response', onResponse)
  report('started')
  try {
    const response = await page.goto(url, { waitUntil: 'load' })
    stage = 'consent'
    report('loaded')
    // Production uses Zaraz for consent. Staging has no Zaraz zone.
    if (usesZarazConsent) {
      await page.waitForFunction(() => {
        const consent = (window as Window & { zaraz?: { consent?: ZarazConsentApi } }).zaraz?.consent
        return consent?.APIReady === true
      })
    }

    // Initial tenant announcements are visitor UI; acknowledge them through
    // their real Close button before testing the site's navigation.
    const announcement = page.getByRole('dialog').filter({
      has: page.getByRole('button', { name: 'Close', exact: true }),
    })
    if (!isDocumentOnlyPublicPath(splitLocalePrefix(new URL(page.url()).pathname).sourcePath)) await waitForNuxtHydration(page)
    if (await announcement.isVisible()) {
      await announcement.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(announcement).toBeHidden()
    }

    report('finished')
    return response
  } catch (error) {
    report('failed')
    throw error
  } finally {
    page.off('request', onRequest)
    page.off('requestfinished', onFinished)
    page.off('requestfailed', onFinished)
    page.off('response', onResponse)
  }
}

// Cloudflare's injected preview toolbar can leave an empty overlay over app controls.
/**
 * A platform page is server-rendered with its buttons already in the HTML, so a
 * click that lands before Nuxt finishes hydrating is a click on a button with no
 * handler yet. Wait for the app to report hydration complete before interacting.
 */
/**
 * The document a dashboard page's HTML carries for its pane `panel` (server/routes/dashboard/[...path].ts), found under the endpoint the shared
 * route table gives that pane. It must be the document its endpoint answers, read back through the endpoint.
 */
export async function embeddedDashboardDocument(page: Page, html: string | undefined, url: string, panel: string): Promise<CatalogScreenDocument> {
  const payload = html && /<script type="application\/json" id="dashboard-payload">([^<]*)<\/script>/.exec(html)?.[1]
  if (!payload) throw new Error(`${url} carries no dashboard payload`)
  const paint = (JSON.parse(payload) as DashboardPage).paint
  if (!paint) throw new Error(`${url} carries no first paint`)
  const level = resolveDashboardLevels(url).find(level => level.id === panel)
  if (!level) throw new Error(`${url} has no ${panel} pane`)
  const embedded = catalogScreenDocumentSchema.parse(paint.documents[level.documentPath])
  const response = await page.request.get(level.documentPath)
  expect(response.status(), await response.text()).toBe(200)
  const read = catalogScreenDocumentSchema.parse(await response.json())
  expect({ title: embedded.title, rows: embedded.rows.map(row => row.id) }).toEqual({ title: read.title, rows: read.rows.map(row => row.id) })
  return embedded
}

export async function waitForNuxtHydration(page: Page | Frame) {
  await page.waitForFunction(() => {
    const root = document.querySelector('#__nuxt') as (Element & {
      __vue_app__?: { $nuxt?: { isHydrating: boolean } }
    }) | null
    return root?.__vue_app__?.$nuxt?.isHydrating === false
  })
}

export async function dismissPreviewToolbar(page: Page) {
  await page.addInitScript(() => {
    const removePreviewModal = () => document.querySelectorAll('.cf_modal_container').forEach(element => element.remove())
    new MutationObserver(removePreviewModal).observe(document, { childList: true, subtree: true })
    removePreviewModal()
  })
}

/** A picture of the whole page. The dashboard scrolls inside its panes, so the window grows until none has more to show. Not for a list that reads more as it grows. */
export async function captureWholePage(page: Page, path: string) {
  const viewport = page.viewportSize()!
  const panes = await page.evaluateHandle(() => [document.documentElement, ...document.querySelectorAll('div, main, section')]
    .filter(pane => pane === document.documentElement || (/auto|scroll/.test(getComputedStyle(pane).overflowY) && pane.checkVisibility())))
  const hidden = () => panes.evaluate(async elements => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return elements.map(pane => pane.scrollHeight - pane.clientHeight)
  })
  // A pane of a fixed height scrolls however tall the window is: only the ones a taller window opens are waited for.
  const before = await hidden()
  await page.setViewportSize({ width: viewport.width, height: viewport.height + 100 })
  const opens = (await hidden()).map((rest, index) => rest < before[index]!)
  await page.setViewportSize(viewport)
  // A sheet is still sliding or fading in when its controls are ready.
  await page.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().endTime !== Infinity).map(animation => animation.finished)))
  let { height } = viewport
  for (let turn = 0; turn < 10; turn += 1) {
    const rest = Math.max(0, ...(await hidden()).filter((_, index) => opens[index]))
    if (!rest) break
    height += rest
    await page.setViewportSize({ width: viewport.width, height })
  }
  await page.screenshot({ path })
  await page.setViewportSize(viewport)
}

export async function saveDashboardFixesEvidence(page: Page, testInfo: TestInfo, name: string, wholePage = false) {
  const artifact = testInfo.outputPath(name)
  if (wholePage) await captureWholePage(page, artifact)
  else await page.screenshot({ path: artifact })
  const directory = '.github/pr-evidence/dashboard-fixes-10'
  await mkdir(directory, { recursive: true })
  await copyFile(artifact, `${directory}/${name}`)
}

/** The next answer to this request keeps the status and headers the server sent and loses its body on the way, which a routed answer cannot do. */
export const cutNextAnswer = (page: Page, method: string, path: string) => page.evaluate(({ method, path }) => {
  const send = window.fetch
  window.fetch = async (input, init) => {
    const response = await send(input, init)
    const url = input instanceof Request ? input.url : String(input)
    if ((init?.method ?? 'GET') !== method || new URL(url, location.href).pathname !== path) return response
    window.fetch = send
    return new Response(new ReadableStream({ start: controller => controller.error(new TypeError('Failed to fetch')) }), response)
  }
}, { method, path })
