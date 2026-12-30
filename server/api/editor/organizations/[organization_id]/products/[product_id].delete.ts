import { jsonResponse } from '~/server/utils/api-response'
import { requireOrganizationAccess } from '~/server/utils/location-access'
import { assertRoleAllows, memberAccessPrincipal } from '~/server/utils/member-access'
import { deleteProduct } from '~/server/utils/product-management'
import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'

/** Delete a product, or remove a home (Remove listing): owners and admins only. */
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  const productId = getRouterParam(event, 'product_id')
  if (!organizationId || !productId) return jsonResponse({ error: 'Organization ID and product ID are required' }, { status: 400 })
  const { db, organization, env, session } = await requireOrganizationAccess(event, organizationId)
  await assertRoleAllows({ ...memberAccessPrincipal(organization.membership, { env, event }), permissions: { products: ['delete'] }, message: 'Only owners and admins can remove a listing' })
  const result = await deleteProduct(db, { organizationId: organization.id, productId, env, actorId: session.user.id })
  return jsonResponse({ success: true, product_id: productId, ...result })
})
