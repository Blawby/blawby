import { defineHandler } from 'nitro'
import { readLeasePacket } from '~/server/domain/agreements'
import { jsonResponse } from '~/server/utils/api-response'
import { agreementRequest, requireLeaseManager } from '~/server/utils/agreement-request'

export default defineHandler(async event => {
  const { env, membership, conversation } = await agreementRequest(event)
  await requireLeaseManager(event, membership)
  const { document, bytes } = await readLeasePacket(env, conversation.organization_id, conversation.booking_id!, 'send')
  return jsonResponse({ file_name: document.file_name, pdf_base64: Buffer.from(bytes).toString('base64') }, { headers: { 'cache-control': 'private, no-store' } })
})
