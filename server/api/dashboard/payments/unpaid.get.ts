import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { readUnpaid } from '~/server/domain/unpaid'

/** Who owes the business: each booking with rent, a balance or a deposit due and unpaid, oldest first (server/domain/unpaid.ts). */
export default defineHandler(async (event) => {
  const { db, organization } = await getDashboardContext(event)
  return jsonResponse({
    ...await readUnpaid(db, { organizationId: organization.id, role: organization.role }),
    // Homes take channel reservations; a firm's or a restaurant's list has none to explain.
    note: organization.vertical === 'lodging' ? 'Airbnb and other channels collect their own payments, so their reservations never appear here.' : null,
  }, { headers: { 'cache-control': 'private, no-store' } })
})
