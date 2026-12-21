import assert from 'node:assert/strict'
import test from 'node:test'
import { HTTPError } from 'nitro'
import { readTogether } from '../../server/utils/dashboard-first-paint.ts'

const refuse = (status: number, message: string) => Promise.reject(new HTTPError({ statusCode: status, message }))

test('a page whose screens refuse is the deepest refusal, and any other failure is the page\'s', async () => {
  // The form names the office it cannot show; the calendar beneath it refuses the same address without saying why.
  await assert.rejects(readTogether([refuse(404, 'calendar'), refuse(404, 'form')]), { status: 404, message: 'form' })
  await assert.rejects(readTogether([Promise.resolve('calendar'), refuse(403, 'form')]), { status: 403, message: 'form' })
  // Sign-in, a server failure and an error that is not an HTTP answer are never replaced by a deeper refusal.
  await assert.rejects(readTogether([refuse(401, 'session'), refuse(404, 'form')]), { status: 401, message: 'session' })
  await assert.rejects(readTogether([refuse(503, 'database'), refuse(404, 'form')]), { status: 503, message: 'database' })
  await assert.rejects(readTogether([Promise.reject(new TypeError('broken')), refuse(404, 'form')]), { name: 'TypeError', message: 'broken' })
  assert.deepEqual(await readTogether([Promise.resolve('calendar'), Promise.resolve(undefined)]), ['calendar', undefined])
})
