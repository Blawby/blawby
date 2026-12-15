import { defineErrorHandler, HTTPError } from 'nitro'
import { useNitroApp } from 'nitro/app'
import { getEventContext } from 'nitro/h3'
import { buildLoginUrl } from '~/shared/auth/return-target'
import { isRecord } from '~/server/utils/type-guards'
import { isDashboardPath } from '~/utils/dashboard-path'
import nuxtErrorHandler from '#nuxt-native-error-handler'

// The native renderer serializes the JSON error result into its internal
// request. Carry the public identity already resolved on the failing request;
// error rendering never repeats its database lookup or metadata validation.
export default defineErrorHandler(async (error, event, helpers) => {
  const context = getEventContext(event)
  const url = new URL(event.req.url)
  if (isDashboardPath(url.pathname) && !context.dashboardPageAssembly) {
    const status = error.unhandled ? 500 : error.status ?? 500
    if (status === 401) return new Response(null, { status: 302, headers: { location: buildLoginUrl({ redirect: url.pathname + url.search }) } })
    const business = status === 403 || status === 404 && isRecord(error.data) && error.data.code === 'ORGANIZATION_NOT_FOUND'
    const unavailable = business ? 'business' : status === 404 ? 'page' : 'read'
    // Nitro has already sent the read error to its error hook. Report any separate assembly error the same way.
    try {
      const [{ renderDashboardPage }, { applicationLocale }] = await Promise.all([
        import('~/server/utils/dashboard-web-page'), import('~/server/utils/localization'),
      ])
      const locale = isRecord(error.data) && error.data.code === 'INVALID_LOCALE' ? 'en' : applicationLocale(event)
      return await renderDashboardPage(event, url, locale, { status, unavailable, context: null })
    } catch (assembly) {
      const failure = HTTPError.isError(assembly) ? assembly : new HTTPError({ cause: assembly, unhandled: true })
      useNitroApp().captureError?.(failure, { event })
      return nuxtErrorHandler(failure, event, helpers)
    }
  }
  if (!context?.organization || !event.req.headers.get('accept')?.includes('text/html') || new URL(event.req.url).pathname.startsWith('/api/')) {
    return nuxtErrorHandler(error, event, helpers)
  }
  return nuxtErrorHandler(error, event, {
    defaultHandler: async (...args) => {
      const result = await helpers.defaultHandler(...args)
      if (args[2]?.json && result.body && typeof result.body === 'object') {
        result.body.tenantContext = {
          organization: context.organization,
          previewAuthorized: context.previewAuthorized === true,
        }
      }
      return result
    },
  })
})
