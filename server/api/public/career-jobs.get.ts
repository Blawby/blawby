import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readPublicCareerJobs } from '~/server/utils/public-career-jobs'

export default defineHandler(async (event) => {
  const organizationId = event.context.organizationId as string | undefined
  if (!organizationId) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
  return jsonResponse(await readPublicCareerJobs(event, organizationId, getQuery(event)))
})
