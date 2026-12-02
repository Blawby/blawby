import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { markOrderReady } from '~/server/domain/goods'
import { jsonResponse } from '~/server/utils/api-response'
import { getDashboardMemberContext } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'
import { orderFulfillmentPermission } from '~/utils/organization-access'

export default defineHandler(async event => {
  const { db, session, organization } = await getDashboardMemberContext(event)
  await assertRoleAllows({ ...organization, permissions: orderFulfillmentPermission })
  const order = await markOrderReady(db, { organizationId: organization.id, orderId: getRouterParam(event, 'order_id')!, actorId: session.user.id })
  return jsonResponse({ order })
})
