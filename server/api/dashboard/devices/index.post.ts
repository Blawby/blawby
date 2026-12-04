import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { deviceRegistration, registerDevice, requireDeviceSession } from '~/server/domain/devices'

export default defineHandler(async (event) => {
  const { db, userId, sessionId } = await requireDeviceSession(event)
  const { resume, session_id, ...body } = await readStrictBody<Record<string, unknown>>(event, {
    kind: 'string', fid: 'string', token: 'string', environment: 'string',
    endpoint: 'string', p256dh: 'string', auth: 'string', resume: 'boolean', session_id: 'string',
  })
  const registration = deviceRegistration(body)
  if (registration.kind !== 'web' && (resume !== undefined || session_id !== undefined)) {
    throw new HTTPError({ statusCode: 400, message: 'Only browser registrations may provide resume or session_id', data: { code: 'INVALID_BODY' } })
  }
  if (session_id !== undefined && session_id !== sessionId) {
    throw new HTTPError({ statusCode: 401, message: 'The browser session has changed', data: { code: 'UNAUTHORIZED', field: 'session_id' } })
  }
  const registered = await registerDevice(db, { ...registration, userId, sessionId, resume: resume === true })
  return jsonResponse({ status: registered ? 'registered' : 'unregistered' }, { headers: { 'cache-control': 'no-store' } })
})
