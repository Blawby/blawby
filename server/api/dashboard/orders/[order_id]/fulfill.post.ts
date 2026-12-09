import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'
import { workspaceOperationsUpdatePermission } from '~/utils/organization-access'
import { fulfillOrder, orderReceiptAccess } from '~/server/domain/goods'

/** Marks the order shipped (carrier, tracking) or collected; the buyer is told. */
export default defineHandler(async event => {
  const { env, db, userId, organization } = await readDashboardMemberResources(event)
  const { organizationId, role } = organization
  await assertRoleAllows({ organizationId, role, permissions: workspaceOperationsUpdatePermission })
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const receipt = await orderReceiptAccess(organization)
  const order = await fulfillOrder(db, env, { organizationId, orderId: getRouterParam(event, 'order_id')!, actorId: userId,
    carrier: body.carrier, tracking_number: body.tracking_number, tracking_url: body.tracking_url })
  return jsonResponse({ order: receipt.project(order) })
})
