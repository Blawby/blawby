import { defineHandler } from 'nitro'
import { SURCHARGE_POLICY } from '~/shared/billing-model'
import { dashboardOrgQueryParam } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'
import { jsonResponse } from '~/server/utils/api-response'
import { readConnect } from '~/server/utils/connect-payout'

export default defineHandler(async (event) => {
  const { organization, can_manage, account, payout, countries, suggested_country } = await readConnect(event, dashboardOrgQueryParam(event) ?? '')
  if (!can_manage) await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['integration'] } })
  return jsonResponse({ success: true, account, payout, countries, suggested_country, surcharge_policy: SURCHARGE_POLICY })
})
