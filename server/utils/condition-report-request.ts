import { getRouterParam } from 'nitro/h3'
import type { H3Event } from 'nitro'
import { dashboardBookingContext } from '~/server/utils/dashboard-bookings'
import { missingReport } from '~/server/domain/condition-reports'
import { CONDITION_KINDS, type ConditionKind } from '~/shared/condition-report'

export async function conditionReportRequest(event: H3Event, action: 'read' | 'update') {
  const kind = getRouterParam(event, 'kind') as ConditionKind
  if (!CONDITION_KINDS.includes(kind)) throw missingReport()
  return { ...await dashboardBookingContext(event, action), kind }
}
