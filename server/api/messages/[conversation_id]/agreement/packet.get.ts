import { defineHandler } from 'nitro'
import { readLeasePacket } from '~/server/domain/agreements'
import { jsonResponse } from '~/server/utils/api-response'
import { agreementRequest, requireAgreementManager } from '~/server/utils/agreement-request'

export default defineHandler(async event => {
  const { env, viewer, conversation } = await agreementRequest(event)
  requireAgreementManager(viewer)
  const { document, bytes } = await readLeasePacket(env, conversation.organization_id, conversation.booking_id!, 'send')
  return jsonResponse({ file_name: document.file_name, pdf_base64: Buffer.from(bytes).toString('base64') }, { headers: { 'cache-control': 'private, no-store' } })
})
