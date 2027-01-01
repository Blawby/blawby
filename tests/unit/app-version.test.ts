import assert from 'node:assert/strict'
import test from 'node:test'
import { H3Event } from 'nitro/h3'
import appVersion from '../../server/middleware/00.app-version.ts'
import { hasCurrentScreens, releasedApp } from '../../server/utils/app-version.ts'

test('raising the iOS minimum blocks an older released iPhone build and admits Android', async () => {
  const headers = new Headers({ 'X-Blawby-App-Version': '1.0 (1)' })
  const event = () => new H3Event(Object.assign(new Request('https://blawby.example/api/account/organizations', { headers }), {
    runtime: { cloudflare: { env: { IOS_MINIMUM_VERSION: '1.9.2 (2)' } } },
  }))
  const outdated = await appVersion(event())
  assert.ok(outdated instanceof Response)
  assert.equal(outdated.status, 426)
  assert.partialDeepStrictEqual(await outdated.json(), { data: { code: 'APP_UPDATE_REQUIRED' } })

  headers.set('X-Blawby-App-Platform', 'android')
  assert.equal(await appVersion(event()), undefined)
})

test('the Swift builds read the earlier answers and the Expo app the current ones', async () => {
  const reads = async (version: string) => {
    const event = new H3Event(Object.assign(new Request('https://blawby.example/api/account/organizations', { headers: { 'X-Blawby-App-Platform': 'ios', 'X-Blawby-App-Version': version } }), {
      runtime: { cloudflare: { env: { IOS_MINIMUM_VERSION: '1.9.2 (2)' } } },
    }))
    assert.equal(await appVersion(event), undefined)
    return releasedApp(event)
  }
  assert.equal(await reads('1.9.6 (74)'), true)
  assert.equal(await reads('2.0.0 (1)'), false)
})

test('only the website and the builds compiled with them are served seasonal rules and lease fields', () => {
  const shown = (headers: Record<string, string>) => hasCurrentScreens(new H3Event(new Request('https://blawby.example/api/dashboard', { headers })))
  assert.equal(shown({ cookie: 'session=1' }), true)
  assert.equal(shown({ authorization: 'Bearer token' }), false)
  assert.equal(shown({ authorization: 'Bearer token', 'X-Blawby-App-Version': '1.9.8 (76)' }), false)
  for (const platform of ['ios', 'android']) {
    const build = platform === 'ios' ? 83 : 2_000_083
    assert.deepEqual(['2.0.0', '2.0.1', '2.0.2'].map(version => shown({ authorization: 'Bearer token', 'X-Blawby-App-Platform': platform, 'X-Blawby-App-Version': `${version} (${build})` })), [false, false, true])
  }
})
