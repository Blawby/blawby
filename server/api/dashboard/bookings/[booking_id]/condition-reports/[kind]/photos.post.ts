import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { conditionReportRequest } from '~/server/utils/condition-report-request'
import { readConditionReports, uploadConditionPhoto } from '~/server/domain/condition-reports'

export default defineHandler(async event => {
  const { db, env, organization, bookingId, userId, kind } = await conditionReportRequest(event, 'update')
  const read = await readConditionReports(db, organization.id, bookingId)
  return jsonResponse(await uploadConditionPhoto(env, read, kind, userId, (await event.req.formData()).get('image')))
})
