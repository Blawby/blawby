import { defineHandler, HTTPError } from 'nitro'
import { saveLeasePacket } from '~/server/domain/agreements'
import { jsonResponse } from '~/server/utils/api-response'
import { agreementRequest, requireLeaseManager } from '~/server/utils/agreement-request'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'

export default defineHandler(async event => {
  requireFinancialBrowserOrAppRequest(event)
  const { env, membership, conversation } = await agreementRequest(event)
  await requireLeaseManager(event, membership)
  const form = await event.req.formData()
  const files = form.getAll('file')
  const intent = form.get('intent')
  const version = Number(form.get('version'))
  if (!files.every(file => file instanceof File) || (intent !== 'send' && intent !== 'store') || !Number.isSafeInteger(version) || version < 1) {
    throw new HTTPError({ statusCode: 422, message: 'Choose how you want to add this lease.' })
  }
  return jsonResponse(await saveLeasePacket(env, conversation.organization_id, conversation.booking_id!, version, { files, intent, template: form.get('source') === 'template' }))
})
