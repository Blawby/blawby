import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { getDashboardMemberContext } from '~/server/utils/dashboard-context'
import { assertRoleAllows, roleAllows } from '~/server/utils/member-access'
import { workspaceOperationsReadPermission, workspaceOperationsUpdatePermission } from '~/utils/organization-access'
import { listOrders, orderReceiptAccess, readOrder } from '~/server/domain/goods'

/** Paid orders, newest first; `open=1` keeps those still to send. `conversation_id` reads the one order a conversation is about. */
export default defineHandler(async event => {
  const { db, organization } = await getDashboardMemberContext(event)
  const { organizationId, role } = organization
  await assertRoleAllows({ organizationId, role, permissions: workspaceOperationsReadPermission })
  const query = getQuery(event)
  const receipt = await orderReceiptAccess(organization)
  if (typeof query.conversation_id === 'string') {
    const [order, canFulfill] = await Promise.all([
      readOrder(db, organizationId, { conversationId: query.conversation_id }),
      roleAllows({ organizationId, role, permissions: workspaceOperationsUpdatePermission }),
    ])
    return jsonResponse({
      order: order && receipt.project(order),
      capabilities: {
        can_fulfill_order: canFulfill && order !== null && order.status === 'paid' && order.fulfilled_at === null
          && order.payment !== null && order.payment.captured_amount > order.payment.refunded_amount,
        can_read_payment: receipt.canReadPayment && Boolean(order?.payment),
      },
    })
  }
  return jsonResponse({ orders: (await listOrders(db, organizationId, query.open === '1')).map(receipt.project) })
})
