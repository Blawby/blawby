import { defineHandler } from 'nitro'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { deviceRegistration, registerDevice, requireDeviceSession } from '~/server/domain/devices'

export default defineHandler(async (event) => {
  const { db, userId, sessionId } = await requireDeviceSession(event)
  const body = await readStrictBody<Record<string, unknown>>(event, { kind: 'string', fid: 'string', token: 'string', environment: 'string', endpoint: 'string', p256dh: 'string', auth: 'string' })
  await registerDevice(db, { ...deviceRegistration(body), userId, sessionId })
  return jsonResponse({ status: 'registered' }, { headers: { 'cache-control': 'no-store' } })
})
