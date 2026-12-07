import { HTTPError, defineHandler } from 'nitro'
import type { PublicResourceProvider } from '~/utils/public-resource-provider'

// Every request runs this middleware, so its readers load when a public page first asks for one rather than in the
// Worker's startup, where they would pull the whole publishing graph into the isolate's module initialization.
export default defineHandler((event) => {
  const provider: PublicResourceProvider = async (options) => {
    options.signal?.throwIfAborted()
    const { finalizeRequestMetrics } = await import('~/server/utils/request-metrics')
    if (!options.organizationId) {
      throw new HTTPError({ statusCode: 500, statusMessage: 'Public organization context unavailable' })
    }
    if (options.resourceKind === 'config') {
      const organizationId = options.organizationId
      const [{ oncePerRequest }, { getPublicConfig }] = await Promise.all([import('~/server/utils/request-scope'), import('~/server/utils/organization-config')])
      const config = await oncePerRequest(event, `public-config:${organizationId}:${options.query.locale ?? ''}`, async () =>
        getPublicConfig(event, organizationId, options.query.locale))
      return finalizeRequestMetrics(event, 'public-config-ssr', config)
    }
    if (options.resourceKind === 'inquiry') {
      const [{ cloudflareEnv }, { readPublicOrganizationLanguage, readPublicSourceLocale }, { preparePublicInquiryForm, readPublicInquiryForm }] = await Promise.all([
        import('~/server/utils/api-response'), import('~/server/utils/localization'), import('~/server/domain/form-questions')])
      const db = cloudflareEnv(event).db
      if (!db) throw new HTTPError({ statusCode: 503, statusMessage: 'Database unavailable' })
      const { organizationId } = options
      if (organizationId !== event.context.organizationId) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
      const source = await readPublicSourceLocale(event, db, organizationId)
      const { locale } = await readPublicOrganizationLanguage(event, db, organizationId, options.query.locale || source.locale, source)
      const saved = event.context.publicInquiryForm as { organizationId: string; locale: string; value: unknown } | undefined
      const form = saved?.organizationId === organizationId && saved.locale === locale
        ? preparePublicInquiryForm(organizationId, locale).read(saved.value)
        : await readPublicInquiryForm(db, organizationId, locale)
      return finalizeRequestMetrics(event, 'public-inquiry-ssr', { success: true, ...form })
    }
    if (options.resourceKind === 'document') {
      if (options.organizationId !== event.context.organizationId) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
      const { readPublicAuthoredPage } = await import('~/server/utils/public-tenant-pages')
      return finalizeRequestMetrics(event, 'public-authored-page-ssr', await readPublicAuthoredPage(event, options.query))
    }
    if (options.resourceKind === 'careers') {
      if (options.organizationId !== event.context.organizationId) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
      const { readPublicCareerJobs } = await import('~/server/utils/public-career-jobs')
      return finalizeRequestMetrics(event, 'public-careers-ssr', await readPublicCareerJobs(event, options.organizationId, options.query))
    }
    if (options.resourceKind === 'shell') {
      const { loadPublicShell } = await import('~/server/utils/public-shell')
      const payload = await loadPublicShell(event, options.organizationId, {
        locale: options.query.locale, }, {
        mutateResponseHeaders: false, signal: options.signal, })
      return finalizeRequestMetrics(event, 'public-shell-ssr', payload)
    }
    const { readPublicRoute } = await import('~/server/utils/public-route')
    const payload = await readPublicRoute(event, options.organizationId, options.query, { signal: options.signal })
    return finalizeRequestMetrics(event, 'public-page-ssr', payload)
  }
  event.context.publicResourceProvider = provider
})
