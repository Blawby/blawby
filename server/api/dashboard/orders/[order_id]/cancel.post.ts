import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { cancelVoucherOrder, orderActionCapabilities, orderReceiptAccess } from '~/server/domain/goods'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'

/** Cancels an unfulfilled order a gift voucher paid for; a card payment's order is cancelled by refunding it. */
export default defineHandler(async event => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  const { organizationId, role } = organization
  await assertRoleAllows({ organizationId, role, permissions: { payments: ['refund'] } })
  const receipt = await orderReceiptAccess(organization)
  const order = await cancelVoucherOrder(db, env, { organizationId, orderId: getRouterParam(event, 'order_id')! })
  return jsonResponse({ order: receipt.project(order), capabilities: { ...orderActionCapabilities(order, true), can_read_payment: receipt.canReadPayment && Boolean(order.payment) } })
})
