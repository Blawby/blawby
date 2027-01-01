import { applicationLocale } from '~/server/utils/localization'
import { defineHandler } from 'nitro'
import { readBookingAgreement } from '~/server/domain/agreements'
import { jsonResponse } from '~/server/utils/api-response'
import { agreementSignerRequest } from '~/server/utils/agreement-request'

/** The booking's agreement as this viewer reads it: what to sign, who has, and what they may do. */
export default defineHandler(async event => {
  const { env, conversation, viewer, actor } = await agreementSignerRequest(event)
  const { agreement, available_signers } = await readBookingAgreement(env, conversation, viewer, actor, applicationLocale(event))
  return jsonResponse({ agreement, can_manage: viewer.canManage, ...(available_signers ? { available_signers } : {}) }, { headers: { 'cache-control': 'private, no-store' } })
})
