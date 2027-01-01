import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { depositRequest } from '~/server/utils/deposit-request'
import { sendDepositStatement } from '~/server/domain/deposit-changes'

/** Sends the guest what became of their deposit, line by line. */
export default defineHandler(async event => {
  const { db, env, actor } = await depositRequest(event)
  return jsonResponse(await sendDepositStatement(db, env, actor, getRouterParam(event, 'booking_id') ?? ''))
})
