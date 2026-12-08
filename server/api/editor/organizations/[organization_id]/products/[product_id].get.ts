import { jsonResponse, rethrowHttpError } from '~/server/utils/api-response'
import { loadDashboardProduct } from '~/server/utils/dashboard-editor-resources'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { readListingScreen } from '~/server/utils/listing-screen'
import { finishCatalogDocument } from '~/server/utils/dashboard-catalog'
import { defineHandler, HTTPError } from 'nitro'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { getQuery, getRouterParam } from 'nitro/h3'
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  const productId = getRouterParam(event, 'product_id')
  if (!organizationId || !productId) return jsonResponse({ error: 'Organization and Product IDs are required' }, { status: 400 })
  try {
    const query = getQuery(event)
    if (query.location_id !== undefined && (typeof query.location_id !== 'string' || !query.location_id.trim())) {
      throw new HTTPError({ statusCode: 400, message: 'Choose a valid location', data: { code: 'INVALID_PRODUCT_SCOPE', field: 'location_id' } })
    }
    let calendar
    if (query.from !== undefined || query.to !== undefined) {
      if (typeof query.from !== 'string' || typeof query.to !== 'string' || !Number.isFinite(Date.parse(query.from)) || !Number.isFinite(Date.parse(query.to)) || Date.parse(query.to) <= Date.parse(query.from)) {
        throw new HTTPError({ statusCode: 400, message: 'Choose valid instants with to after from', data: { code: 'INVALID_SESSION_WINDOW', field: 'from,to' } })
      }
      calendar = { fromInstant: new Date(query.from).toISOString(), toInstant: new Date(query.to).toISOString(), scope: 'editor' as const, now: new Date().toISOString() }
    }
    const result = await loadDashboardProduct(event, organizationId, query.location_id as string | undefined ?? null, productId, {
      editor: query.editor === '1' || query.document === 'true' || typeof query.field === 'string', calendar,
      template: query.include === 'agreement_template', collectionMembership: query.field === 'collections' || query.include === 'collection_membership',
    })
    // A stay's other documents are its listing screens.
    if (query.document === 'true' && result.product.kind === 'stay' && (typeof query.field === 'string' ? !Object.hasOwn(result.field_documents ?? {}, query.field) : !result.offering)) {
      const { organization } = await readDashboardMemberResources(event, organizationId)
      const document = await readListingScreen(event, organization.slug, productId, typeof query.field === 'string' ? query.field : query.guide === 'arrival' ? 'arrival' : 'index')
      finishCatalogDocument(event, document)
      return jsonResponse(document, { headers: { 'cache-control': 'private, no-store' } })
    }
    const payload = typeof query.field === 'string' ? result.field_documents?.[query.field] : query.document === 'true' ? result.offering : result
    if (!payload || query.field !== undefined && (typeof query.field !== 'string' || !Object.hasOwn(result.field_documents ?? {}, query.field))) {
      throw new HTTPError({ statusCode: 404, statusMessage: 'This Product editor document is unavailable' })
    }
    // A catalog document gets its media library's words; an agreement's own document has none.
    if ((query.document === 'true' || typeof query.field === 'string') && 'rows' in payload) finishCatalogDocument(event, payload as CatalogScreenDocument)
    return jsonResponse(payload, { headers: { 'cache-control': 'private, no-store' } })
  } catch (error) {
    rethrowHttpError(error)
    return jsonResponse({ error: 'Failed to load Product' }, { status: 500 })
  }
})
