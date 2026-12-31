import { platformLocale } from '~/shared/platform-locales'
import { isCareerJobPath } from '~/shared/career-jobs'
import { resolveTenantLocalePath, splitLocalePrefix } from '~/utils/tenant-locale-path'
import { normalizeTenantPagePath } from '~/utils/tenant-page-blocks'

export default defineNuxtRouteMiddleware(to => {
  if (import.meta.client) return
  const event = useRequestEvent()
  if (!event || event.context.previewAuthorized === true) return
  const { organization } = useTenantOrganization()
  if (to.meta.authoredPagePlatformOnly && organization.site.slug !== 'platform') return
  const candidate = splitLocalePrefix(to.path).localeSegment
  const routing = resolveTenantLocalePath(to.path, candidate && platformLocale(candidate) ? [candidate] : [])
  if (isCareerJobPath(routing.sourcePath)) return
  const path = normalizeTenantPagePath(routing.sourcePath === '/' ? organization.site.pageDocuments.recipes.home : routing.sourcePath)
  const preloaded = event.context.publicAuthoredPage as {
    organizationId: string; locale: string; path: string; identity: object | null
  } | undefined
  if (preloaded?.organizationId === organization.id && preloaded.path === path
    && preloaded.locale === useState<string>('public-locale').value && preloaded.identity === null) {
    throw createError({ statusCode: 404, statusMessage: 'Tenant page not found' })
  }
})
