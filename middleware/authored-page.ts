import { platformLocale } from '~/shared/platform-locales'
import { resolveTenantLocalePath, splitLocalePrefix } from '~/utils/tenant-locale-path'
import { normalizeTenantPagePath } from '~/utils/tenant-page-blocks'
import type { preparePublicAuthoredPage } from '~/server/utils/public-tenant-pages'

export default defineNuxtRouteMiddleware(to => {
  if (import.meta.client) return
  const event = useRequestEvent()
  if (!event || event.context.previewAuthorized === true) return
  const { organization } = useTenantOrganization()
  if (to.meta.authoredPagePlatformOnly && organization.site.slug !== 'platform') return
  const candidate = splitLocalePrefix(to.path).localeSegment
  const routing = resolveTenantLocalePath(to.path, candidate && platformLocale(candidate) ? [candidate] : [])
  const path = normalizeTenantPagePath(routing.sourcePath === '/' ? organization.site.pageDocuments.recipes.home : routing.sourcePath)
  const preloaded = event.context.publicAuthoredPage as {
    organizationId: string; locale: string; path: string; plan: ReturnType<typeof preparePublicAuthoredPage>
  } | undefined
  if (preloaded?.organizationId === organization.id && preloaded.path === path
    && preloaded.locale === useState<string>('public-locale').value && preloaded.plan.identity?.results.length === 0) {
    throw createError({ statusCode: 404, statusMessage: 'Tenant page not found' })
  }
})
