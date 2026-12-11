import assert from 'node:assert/strict'
import test from 'node:test'
import { H3Event } from 'nitro/h3'
import { createPreviewToken, resolvePreviewAuthorization } from '../../server/utils/preview-token.ts'

test('a tenant preview authorizes the same URL and cookie across server clock changes', async ({ mock }) => {
  const secret = 'local-preview-test-key'
  const organization = 'legal'
  const issued = Date.UTC(2026, 0, 1)
  mock.timers.enable({ apis: ['Date'], now: issued })
  const token = await createPreviewToken(secret, organization)
  const url = new URL('https://legal.example/blog/draft')
  url.searchParams.set('preview_token', token)

  for (const hours of [0, 12, 30 * 24]) {
    mock.timers.setTime(issued + hours * 60 * 60 * 1000)
    const opened = new H3Event(new Request(url))
    assert.equal(await resolvePreviewAuthorization(opened, organization, secret), true)
    const cookie = opened.res.headers.get('set-cookie')!
    assert.doesNotMatch(cookie, /;\s*(?:Expires|Max-Age)=/i)
    const followed = new H3Event(new Request(new URL(url.pathname, url), {
      headers: { Cookie: cookie.split(';')[0]! },
    }))
    assert.equal(await resolvePreviewAuthorization(followed, organization, secret), true)
    assert.equal(await resolvePreviewAuthorization(new H3Event(new Request(url)), 'restaurant', secret), false)
  }
})
