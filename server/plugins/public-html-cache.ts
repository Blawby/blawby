import { getEventContext, type HTTPEvent } from 'nitro/h3'
import { definePlugin } from 'nitro'
import { isNonIndexableHost, isPrivateSeoPath } from '~/server/utils/seo-policy'
import { hostnameOf, isNonProductionHost } from '~/server/utils/tenant-hosts'
import { cachePublicHtml, isPreviewRequest } from '~/server/utils/edge-cache'
import { isDemoHost, isDemoOrganization } from '~/shared/demo'
import { TENANT_TYPES } from '~/server/utils/tenant-routing'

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
    // Only the Worker's internal cache key includes the current tenant revision and build.
    const hasPolicy = response.headers.has('cache-control')
    response.headers.set('cache-control', PRIVATE_CACHE_CONTROL)
    if (isNonProductionHost(url.hostname) || isNonProductionHost(requestHost)
      || isNonIndexableHost(url.hostname) || isNonIndexableHost(requestHost) || isDemo) {
      response.headers.set('pragma', 'no-cache')
      response.headers.set('expires', '0')
      return
    }
    if (hasPolicy || response.status !== 200 || response.headers.get('x-edge-cache') === 'HIT') return
    const organizationId = context.organizationId
    if (typeof organizationId === 'string' && organizationId) {
      await cachePublicHtml(event, organizationId, organization?.subdomain, response)
    }
  })
})
