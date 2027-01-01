import { defineHandler, HTTPError } from 'nitro'
import { storeAgreement } from '~/server/domain/agreements'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { agreementRequest, requireAgreementManager } from '~/server/utils/agreement-request'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'

/** The business keeps a copy that was already signed on the booking. */
export default defineHandler(async event => {
  requireFinancialBrowserOrAppRequest(event)
  const { env, conversation, viewer, actor } = await agreementRequest(event)
  requireAgreementManager(viewer)
  if (event.req.headers.get('content-type')?.startsWith('application/json')) {
    const data = await readRequiredBody<{ lease_packet?: boolean; lease_version?: number }>(event)
    if (data.lease_packet !== true) throw new HTTPError({ statusCode: 400, message: 'Choose a PDF', data: { code: 'FILE_REQUIRED', field: 'file' } })
    await storeAgreement(env, conversation, actor, { version: data.lease_version })
    return jsonResponse({ stored: true }, { status: 201 })
  }
  const files = (await event.req.formData()).getAll('file')
  if (!files.length || !files.every(file => file instanceof File)) throw new HTTPError({ statusCode: 400, message: 'Choose a PDF', data: { code: 'FILE_REQUIRED', field: 'file' } })
  await storeAgreement(env, conversation, actor, files)
  return jsonResponse({ stored: true }, { status: 201 })
})
