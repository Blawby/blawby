import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { applicationLocale } from '~/server/utils/localization'
import { depositRequest } from '~/server/utils/deposit-request'
import { requestDepositReturn } from '~/server/domain/deposit-changes'

/** Prepares the refund that returns a deposit; approving it is the refund approval every refund has. */
export default defineHandler(async event => {
  const { db, actor, role } = await depositRequest(event)
  const { note } = await readRequiredBody<{ note?: unknown }>(event)
  return jsonResponse(await requestDepositReturn(db, { organizationId: actor.organizationId, userId: actor.actorId, role }, getRouterParam(event, 'booking_id') ?? '', typeof note === 'string' ? note : undefined, applicationLocale(event)))
})
