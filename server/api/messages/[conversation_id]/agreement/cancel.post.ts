import { defineHandler, HTTPError } from 'nitro'
import { cancelAgreement } from '~/server/domain/agreements'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { agreementRequest, requireAgreementManager } from '~/server/utils/agreement-request'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'

export default defineHandler(async event => {
  requireFinancialBrowserOrAppRequest(event)
  const { env, conversation, viewer, actor } = await agreementRequest(event)
  requireAgreementManager(viewer)
  const body = event.req.body ? await readStrictBody<{ document_id?: string }>(event, { document_id: 'string' }) : {}
  if (body.document_id === '') throw new HTTPError({ statusCode: 422, message: 'Choose the document to withdraw' })
  await cancelAgreement(env, conversation, actor, body.document_id)
  return jsonResponse({ cancelled: true })
})
