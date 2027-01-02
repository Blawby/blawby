import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { assertRoleAllows, BATCH_VIEWER, roleAllows } from '~/server/utils/member-access'
import { roleMatchesSql, rolesAllowing, workspaceOperationsReadPermission, workspaceOperationsUpdatePermission } from '~/utils/organization-access'
import { orderActionCapabilities, orderReceiptAccess, orderRecordFromRow, orderRecordQuery } from '~/server/domain/goods'

/** Paid orders, newest first; `open=1` keeps those still to send. `conversation_id` reads the one order a conversation is about. */
export default defineHandler(async event => {
  const query = getQuery(event)
  const where = typeof query.conversation_id === 'string' ? { conversationId: query.conversation_id } : { open: query.open === '1' }
  const canRead = roleMatchesSql(BATCH_VIEWER.role, rolesAllowing(workspaceOperationsReadPermission))
  const scope = { sql: `CASE WHEN ${canRead} THEN ${BATCH_VIEWER.organization} END` }
  const { organization, rows } = await readDashboardMemberResources(event, undefined, [orderRecordQuery(scope, where, query.include_email_delivery !== '1')])
  const { organizationId, role } = organization
  await assertRoleAllows({ organizationId, role, permissions: workspaceOperationsReadPermission })
  const receipt = await orderReceiptAccess(organization)
  const orders = rows[0]!.results.map(orderRecordFromRow).filter(order => order !== null)
  if ('conversationId' in where) {
    const order = orders[0] ?? null
    const canFulfill = await roleAllows({ organizationId, role, permissions: workspaceOperationsUpdatePermission })
    return jsonResponse({
      order: order && receipt.project(order),
      capabilities: {
        ...orderActionCapabilities(order, canFulfill),
        can_read_payment: receipt.canReadPayment && Boolean(order?.payment),
      },
    })
  }
  return jsonResponse({ orders: orders.map(receipt.project) })
})
