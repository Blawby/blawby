import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { cancelVoucherOrder, orderActionCapabilities, orderReceiptAccess } from '~/server/domain/goods'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'

/** Gives an order's gift voucher back what it paid, cancelling the order unless it was fulfilled; a card payment's order is refunded instead. */
export default defineHandler(async event => {
  const { env, db, userId, organization } = await readDashboardMemberResources(event)
  const { organizationId, role } = organization
  await assertRoleAllows({ organizationId, role, permissions: { payments: ['refund'] } })
  const receipt = await orderReceiptAccess(organization)
  const order = await cancelVoucherOrder(db, env, { organizationId, orderId: getRouterParam(event, 'order_id')!, actorId: userId })
  return jsonResponse({ order: receipt.project(order), capabilities: { ...orderActionCapabilities(order, true), can_read_payment: receipt.canReadPayment && Boolean(order.payment) } })
})
