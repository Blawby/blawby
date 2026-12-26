import { getEventContext, type HTTPEvent } from 'nitro/h3'
import { definePlugin } from 'nitro'
import { isNonIndexableHost, isPrivateSeoPath, isUnsharedHtmlPath } from '~/server/utils/seo-policy'
import { hostnameOf, isNonProductionHost } from '~/server/utils/tenant-hosts'
import { cachePublicHtml, hasAuthSessionCookie, isPreviewRequest } from '~/server/utils/edge-cache'
import { isDemoHost, isDemoOrganization } from '~/shared/demo'
import { TENANT_TYPES } from '~/server/utils/tenant-routing'

const PRODUCTION_CACHE_CONTROL = 'public, s-maxage=60, stale-while-revalidate=300, max-age=0'
const PRIVATE_CACHE_CONTROL = 'private, no-store, max-age=0'

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('response', async (response, event: HTTPEvent) => {
    if (response.status === 101) return
    const request = event.req
    const url = new URL(request.url)
    const pathname = url.pathname
    // A preview is one owner looking at their own site: never public-cached,
    // never indexed. It is signalled by the token in the URL on the first
    // request and by the preview cookie on every request after it.
    const cookies = request.headers.get('cookie') ?? ''
    const preview = isPreviewRequest(url, cookies)
    const context = getEventContext(event)
    const isPlatform = context.tenantType === TENANT_TYPES.PLATFORM
    const privatePath = isPrivateSeoPath(pathname, { isPlatform }) || preview
    const requestHost = hostnameOf(request.headers.get('host') || '')
    const organization = context.organization as { subdomain?: string } | undefined
    const isDemo = isDemoHost(url.hostname) || isDemoHost(requestHost) || isDemoOrganization(organization)
    if (isNonIndexableHost(url.hostname) || isNonIndexableHost(requestHost) || isDemo || privatePath) {
      response.headers.set('x-robots-tag', 'noindex, nofollow, noarchive')
    }
    if (privatePath) response.headers.set('cache-control', PRIVATE_CACHE_CONTROL)
    if (preview) response.headers.set('referrer-policy', 'no-referrer')

    const contentType = response.headers.get('content-type') || ''
    if (!contentType.includes('text/html')) return
    if (privatePath) return

    const nonProduction = isNonProductionHost(url.hostname) || isNonProductionHost(requestHost)
      || isNonIndexableHost(url.hostname) || isNonIndexableHost(requestHost) || isDemo
    if (nonProduction || hasAuthSessionCookie(cookies) || request.headers.has('authorization') || isUnsharedHtmlPath(pathname)) {
      response.headers.set('cache-control', PRIVATE_CACHE_CONTROL)
    }
    if (nonProduction) {
      response.headers.set('pragma', 'no-cache')
      response.headers.set('expires', '0')
    }
    if (response.status !== 200) return
    if (response.headers.get('x-edge-cache') === 'HIT') {
      response.headers.set('cache-control', PRODUCTION_CACHE_CONTROL)
      return
    }
    if (response.headers.has('cache-control')) return
    response.headers.set('cache-control', PRODUCTION_CACHE_CONTROL)

    const organizationId = context.organizationId
    if (typeof organizationId === 'string' && organizationId) {
      await cachePublicHtml(event, organizationId, organization?.subdomain, response)
    }
  })
})
