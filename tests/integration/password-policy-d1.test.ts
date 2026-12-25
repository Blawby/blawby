import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { hashPassword } from 'better-auth/crypto'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import { applySchema } from './support/schema.ts'

// The password policy applies where a password is chosen, and sign-in answers
// the same for an email with no password as for a wrong one.

const BASE = 'https://proof.example'

test('sign-in does not apply the password policy; choosing a password does', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'password-policy-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('with-password', 'A', 'with-password@proof.example', 1, 0, 0), ('without-password', 'B', 'without-password@proof.example', 1, 0, 0)").run()
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('credential', 'with-password', 'credential', 'with-password', ?, 0, 0)").bind(await hashPassword('ProofPassword123!')).run()
    const auth = createAuth({
      DB: db, BETTER_AUTH_SECRET: 'password-policy-proof-secret-long-enough-for-auth',
      BETTER_AUTH_URL: BASE, NUXT_PUBLIC_PLATFORM_DOMAIN: BASE,
      STRIPE_SECRET_KEY: 'sk_test_password_policy_no_provider_requests',
      EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only',
      E2E_ALLOW_DEV_ROUTES: 'true', E2E_DEV_ROUTE_SECRET: 'sign-in-proof-secret',
    } as CloudflareEnv)
    const post = async (path: string, body: Record<string, unknown>) => {
      const response = await auth.handler(new Request(`${BASE}/api/auth${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, 'x-dev-route-secret': 'sign-in-proof-secret' }, body: JSON.stringify(body) }))
      return { status: response.status, code: (await response.json() as { code?: string }).code }
    }

    // A password that fails the policy, against an email with no password,
    // an email with one, and an email nobody has: one answer for all three.
    const rejected = { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' }
    for (const email of ['without-password@proof.example', 'with-password@proof.example', 'nobody@proof.example']) {
      assert.deepEqual(await post('/sign-in/email', { email, password: 'lowercaseonly' }), rejected, email)
    }
    const signedIn = await auth.handler(new Request(`${BASE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, 'x-dev-route-secret': 'sign-in-proof-secret' }, body: JSON.stringify({ email: 'with-password@proof.example', password: 'ProofPassword123!' }) }))
    assert.equal(signedIn.status, 200)
    const cookie = signedIn.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const session = await auth.handler(new Request(`${BASE}/api/auth/get-session`, { headers: { cookie } }))
    assert.equal((await session.json() as { user: { id: string } }).user.id, 'with-password')

    // Choosing a password still meets the policy.
    assert.deepEqual(await post('/sign-up/email', { name: 'C', email: 'new@proof.example', password: 'lowercaseonly' }), { status: 400, code: 'INVALID_PASSWORD' })
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM user WHERE email = 'new@proof.example'").first('n'), 0)
    assert.deepEqual(await post('/reset-password', { token: 'any', newPassword: 'lowercaseonly' }), { status: 400, code: 'INVALID_PASSWORD' })
    assert.equal((await post('/sign-up/email', { name: 'C', email: 'new@proof.example', password: 'NewPassword123!' })).status, 200)
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM account a JOIN user u ON u.id = a.userId WHERE u.email = 'new@proof.example' AND a.providerId = 'credential'").first('n'), 1)
  } finally {
    await runtime.dispose()
  }
})

// Better Auth keys sign-in attempts on the address Cloudflare reports in cf-connecting-ip: one address's fourth attempt
// within ten seconds is refused while another address still signs in, and every request with no address shares one count.
// The session read is not limited.
test('sign-in attempts are limited per client address and the session read is not', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'sign-in-limit-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    const auth = createAuth({
      DB: db, BETTER_AUTH_SECRET: 'sign-in-limit-proof-secret-long-enough-for-auth',
      BETTER_AUTH_URL: BASE, NUXT_PUBLIC_PLATFORM_DOMAIN: BASE,
      STRIPE_SECRET_KEY: 'sk_test_sign_in_limit_no_provider_requests',
      EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only',
    } as CloudflareEnv)
    const attempt = async (address: string | null) => {
      const response = await auth.handler(new Request(`${BASE}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: BASE, ...address ? { 'cf-connecting-ip': address } : {} },
        body: JSON.stringify({ email: 'nobody@proof.example', password: 'WrongPassword123!' }),
      }))
      return { status: response.status, retryAfter: response.headers.get('x-retry-after') }
    }
    const refused = (seconds: string | null) => Number(seconds) > 0 && Number(seconds) <= 10

    for (let i = 0; i < 3; i++) assert.deepEqual(await attempt('203.0.113.1'), { status: 401, retryAfter: null })
    const fourth = await attempt('203.0.113.1')
    assert.equal(fourth.status, 429)
    assert.ok(refused(fourth.retryAfter), `X-Retry-After ${fourth.retryAfter}`)
    assert.deepEqual(await attempt('203.0.113.2'), { status: 401, retryAfter: null })

    for (let i = 0; i < 3; i++) assert.deepEqual(await attempt(null), { status: 401, retryAfter: null })
    assert.equal((await attempt(null)).status, 429)

    // The session read is never limited: one address reads it far past Better Auth's default of 100.
    const reads = await Promise.all(Array.from({ length: 150 }, () => auth.handler(new Request(`${BASE}/api/auth/get-session`, { headers: { 'cf-connecting-ip': '203.0.113.3' } }))))
    assert.deepEqual([...new Set(reads.map(response => response.status))], [200])
  } finally {
    await runtime.dispose()
  }
})
