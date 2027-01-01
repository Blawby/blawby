// Tenant resolution already admits only live or preview-authorized sites.
// Routing owns platform-only path refusal and a site's canonical host redirect.
import { HTTPError, defineHandler } from 'nitro'
import { redirect } from 'nitro/h3'
import { cloudflareEnv } from '~/server/utils/api-response'
import { isTenantOnlySeoPath } from '~/server/utils/seo-policy'
import { platformHostname } from '~/server/utils/tenant-hosts'
import { hasPublicLocationPages, isPublicLocationPath } from '~/utils/site-routing'
import { splitLocalePrefix } from '~/utils/tenant-locale-path'
import { TENANT_TYPES } from '~/server/utils/tenant-routing'

export default defineHandler((event) => {
  const { tenantType, canonicalDomain, tenantHost } = event.context
  if (tenantType === TENANT_TYPES.PLATFORM) {
    if (isTenantOnlySeoPath(event.url.pathname)) throw new HTTPError({ statusCode: 404, statusMessage: 'Page not found' })
    return
  }
  if (tenantType !== TENANT_TYPES.TENANT) return
  const { pathname, search } = event.url
  const organization = event.context.organization as { vertical?: string | null } | undefined
  const { sourcePath } = splitLocalePrefix(pathname)
  if (!hasPublicLocationPages(organization?.vertical)
    && (isPublicLocationPath(sourcePath) || pathname.startsWith('/api/public/locations/'))) {
    throw new HTTPError({ statusCode: 404, statusMessage: 'Page not found' })
  }
  if (event.context.previewAuthorized === true) return

  const freeDomain = platformHostname(cloudflareEnv(event))
  if (canonicalDomain && !String(canonicalDomain).endsWith(`.${freeDomain}`)
    && tenantHost !== canonicalDomain && !pathname.startsWith('/api/')) {
    return redirect(`https://${canonicalDomain}${pathname}${search}`, 301)
  }
})
