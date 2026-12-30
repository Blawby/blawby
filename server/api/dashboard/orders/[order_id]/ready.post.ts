import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { markOrderReady, orderActionCapabilities, orderReceiptAccess } from '~/server/domain/goods'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'
import { workspaceOperationsUpdatePermission } from '~/utils/organization-access'

export default defineHandler(async event => {
  const { db, userId, organization } = await readDashboardMemberResources(event)
  const { organizationId, role } = organization
  await assertRoleAllows({ organizationId, role, permissions: workspaceOperationsUpdatePermission })
  const receipt = await orderReceiptAccess(organization)
  const order = await markOrderReady(db, { organizationId, orderId: getRouterParam(event, 'order_id')!, actorId: userId })
  return jsonResponse({ order: receipt.project(order), capabilities: { ...orderActionCapabilities(order, true), can_read_payment: receipt.canReadPayment && Boolean(order.payment) } })
})
