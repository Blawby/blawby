import { defineHandler } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { saveGuestReviewFeedback } from '~/server/utils/review-management'
import { requestNow } from '~/server/utils/request-scope'
import { routeId, taskRouteContext } from '~/server/utils/task-route'

export default defineHandler(async event => {
  const { db, principal } = await taskRouteContext(event)
  return jsonResponse(await saveGuestReviewFeedback(db, principal, routeId(event, 'task_id'), await readRequiredBody(event), requestNow(event)))
})
