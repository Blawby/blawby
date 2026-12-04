import type { Ref } from 'vue'
import { isCatalogScreenDocument } from '~/shared/catalog-screen'
import type { DashboardDocumentLink } from '~/shared/dashboard-presentation'

/** Menu and section projections share the hosting page’s signed catalog facts. */
export function useDashboardCatalogScreen(link: Ref<DashboardDocumentLink>, visible: Ref<boolean>) {
  const scope = useDashboardRouteScope()
  return useAsyncData(
    () => catalogScreenCacheKey(link.value, visible.value),
    (_app, { signal }) => visible.value ? loadDashboardCatalogScreen(link.value, scope.value?.orgSlug, signal) : Promise.resolve(null),
  )
}

export function catalogScreenCacheKey(link: DashboardDocumentLink, visible = true) {
  return `dashboard-catalog:${link.document.endpoint}${visible ? '' : ':hidden'}`
}

export async function loadDashboardCatalogScreen(link: DashboardDocumentLink, slug: string | undefined, signal: AbortSignal) {
  if (!slug) throw createError({ statusCode: 400, statusMessage: 'Catalog organization is required' })
  if (import.meta.server) {
    const provider = useRequestEvent()?.context.dashboardDocumentProvider as { catalog: (org: string, query: Record<string, string>) => Promise<unknown> } | undefined
    const query = Object.fromEntries(new URLSearchParams(link.document.endpoint.split('?')[1]))
    const result = await provider?.catalog(slug, query)
    if (!isRecord(result) || !isCatalogScreenDocument(result.document)) throw createError({ statusCode: 502, statusMessage: 'Invalid dashboard catalog' })
    return result.document
  }
  return applicationFetch(link.document.endpoint, { validate: isCatalogScreenDocument, signal })
}
