import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { assertOrganizationWideAccess, BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { assertUnpaidReader, unpaidBookings, unpaidQuery, type UnpaidRow } from '~/server/domain/unpaid'
import { roleMatchesSql, workspaceManagementRoles } from '~/utils/organization-access'

/** Who owes the business: each booking with rent, a balance or a deposit due and unpaid, oldest first (server/domain/unpaid.ts). */
export default defineHandler(async (event) => {
  const canRead = roleMatchesSql(BATCH_VIEWER.role, workspaceManagementRoles)
  const scope = { sql: `CASE WHEN ${canRead} THEN ${BATCH_VIEWER.organization} END` }
  const { db, env, organization, rows: [unpaid] } = await readDashboardMemberResources(event, undefined, [unpaidQuery(scope, undefined, BATCH_VIEWER)])
  const principal = memberAccessPrincipal(organization, { env, event })
  await assertOrganizationWideAccess(db, principal)
  await assertUnpaidReader(principal)
  return jsonResponse({
    bookings: unpaidBookings(unpaid!.results as UnpaidRow[]),
    // Homes take channel reservations; a firm's or a restaurant's list has none to explain.
    note: organization.vertical === 'lodging' ? 'Airbnb and other channels collect their own payments, so their reservations never appear here.' : null,
  }, { headers: { 'cache-control': 'private, no-store' } })
})
