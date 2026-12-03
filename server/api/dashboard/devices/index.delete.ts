import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { deviceRegistration, requireDeviceSession, unregisterDevice } from '~/server/domain/devices'

export default defineHandler(async (event) => {
  const { db, userId, sessionId } = await requireDeviceSession(event)
  const { session_id, ...body } = await readStrictBody<Record<string, unknown>>(event, {
    kind: 'string', fid: 'string', token: 'string', endpoint: 'string', session_id: 'string',
  })
  const registration = deviceRegistration(body)
  if (session_id !== undefined) {
    if (registration.kind !== 'web') throw new HTTPError({ statusCode: 400, message: 'Only browsers may provide session_id', data: { code: 'INVALID_BODY' } })
    if (session_id !== sessionId) throw new HTTPError({ statusCode: 401, message: 'The browser session has changed', data: { code: 'UNAUTHORIZED', field: 'session_id' } })
  }
  await unregisterDevice(db, registration, { userId, sessionId })
  return jsonResponse({ status: 'unregistered' }, { headers: { 'cache-control': 'no-store' } })
})
