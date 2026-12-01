import { defineHandler } from 'nitro'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { deviceRegistration, requireDeviceSession, unregisterDevice } from '~/server/domain/devices'

export default defineHandler(async (event) => {
  const { db, userId, sessionId } = await requireDeviceSession(event)
  const body = await readStrictBody<Record<string, unknown>>(event, { kind: 'string', fid: 'string', token: 'string', endpoint: 'string' })
  await unregisterDevice(db, deviceRegistration(body), { userId, sessionId })
  return jsonResponse({ status: 'unregistered' }, { headers: { 'cache-control': 'no-store' } })
})
