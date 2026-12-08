import { catalogProductDocument } from '~/shared/catalog-screen'
import { productEditorPath } from '~/server/utils/dashboard-links'
import type { CreateProductInput } from '~/server/types/products'
import { jsonResponse, readRequiredBody, rethrowHttpError } from '~/server/utils/api-response'
import { requireOrganizationAccess } from '~/server/utils/location-access'
import { createProduct } from '~/server/utils/product-management'
import type { TenantPageEditorInput } from '~/server/utils/content/pages'
import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'

type ProductPageIntent = Omit<TenantPageEditorInput, 'product_id' | 'page_id' | 'locale' | 'path'> & { path?: string }

/** The page intent as the page writer takes it; anything else is the caller's mistake. */
function pageIntent(value: unknown): ProductPageIntent | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value) || typeof value.title !== 'string' || (value.path !== undefined && typeof value.path !== 'string')) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'page must be an object with a title and, optionally, a path' })
  }
  return value as unknown as ProductPageIntent
}

export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) return jsonResponse({ error: 'Organization ID is required' }, { status: 400 })
  try {
    const { db, env, session, organization } = await requireOrganizationAccess(event, organizationId)
    const { page, idempotency_key: idempotencyKey, placement, ...product } = await readRequiredBody<CreateProductInput & {
      page?: unknown; idempotency_key?: string; placement?: unknown
    }>(event)
    if (placement !== undefined && (!isRecord(placement) || Object.keys(placement).some(field => !['location_id', 'collection_id', 'image_asset_id'].includes(field))
      || Object.entries(placement).some(([field, value]) => !((field === 'location_id' || field === 'image_asset_id') && value === null)
        && (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value))))) {
      throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a valid catalog placement', data: { field: 'placement', mutation_applied: false } })
    }
    const locationId = isRecord(placement) && typeof placement.location_id === 'string' ? placement.location_id : null
    const collectionId = isRecord(placement) && typeof placement.collection_id === 'string' ? placement.collection_id : undefined
    const imageAssetId = isRecord(placement) && typeof placement.image_asset_id === 'string' ? placement.image_asset_id : undefined
    const intent = pageIntent(page)
    // Creating from a site's editor means that site carries the product. It
    // is NOT published by that act: publication is a separate, explicit state,
    // written with the product so it is carried from the first moment it exists.
    const created = await createProduct(db, {
      organizationId: organization.id,
      env,
      product,
      actor: { actorId: session.user.id },
      publication: { published: false },
      ...(intent ? { page: { data: intent, env } } : {}),
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      ...(locationId || collectionId || imageAssetId ? {
        placement: { location_id: locationId, ...(collectionId ? { collection_id: collectionId } : {}), ...(imageAssetId ? { image_asset_id: imageAssetId } : {}) },
      } : {}),
    })
    if (locationId && !created.locations.some(place => place.location_id === locationId)
      || collectionId && !created.collections.some(section => section.collection_id === collectionId)
      || imageAssetId && created.image?.asset_id !== imageAssetId) {
      throw new HTTPError({ statusCode: 409, statusMessage: 'The created product’s catalog placement changed. Reopen the saved product to review it.' })
    }
    const editor = created.kind === 'stay' ? undefined : {
      to: productEditorPath(organization.slug, created.id, locationId),
      document: catalogProductDocument(organization.slug, created.id, locationId),
    }
    return jsonResponse({ success: true, product: created, organization_id: organizationId, editor }, { status: 201 })
  } catch (error) {
    rethrowHttpError(error)
    console.error('product_create_failed', { organizationId, error: error instanceof Error ? error.message : String(error) })
    return jsonResponse({ error: 'Failed to create product' }, { status: 500 })
  }
})
