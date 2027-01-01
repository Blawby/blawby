import { defineHandler } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { conditionReportRequest } from '~/server/utils/condition-report-request'
import { saveConditionReport } from '~/server/domain/condition-report-invitations'

export default defineHandler(async event => {
  const { env, organization, userId, bookingId, kind } = await conditionReportRequest(event, 'update')
  const read = await saveConditionReport(env, organization.id, userId, bookingId, kind, await readRequiredBody(event))
  return jsonResponse({ report: read.reports.find(report => report.kind === kind) })
})
