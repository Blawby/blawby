/**
 * Verifies, and with --apply registers, Blawby's webhook in a Channex account:
 * callback <BETTER_AUTH_URL>/api/integrations/channex/webhook, every event the
 * handler takes (CHANNEX_WEBHOOK_EVENTS), and the Worker's webhook secret in
 * x-channex-webhook-secret. Repeating it over a matching webhook changes nothing.
 *
 *   CHANNEX_API_KEY=<key> CHANNEX_WEBHOOK_SECRET=<secret> \
 *     corepack yarn channex:webhook --env <staging|production> [--apply]
 *
 * Each environment uses a global webhook in its account, including for homes
 * added after registration. Active property overrides for that callback use
 * the same event subscription. The account URL comes from wrangler.toml.
 *
 * The key and secret are read from the process environment: Cloudflare
 * secrets cannot be read back, and the secret must be the one the Worker holds.
 * Exits non-zero when a webhook is missing or differs and --apply was not
 * given, or when Channex does not list what --apply wrote.
 */
import { parseArgs } from 'node:util'
import { unstable_readConfig } from 'wrangler'
import { ChannexError } from '../server/integrations/channex/client.ts'
import { ensureChannexWebhooks } from '../server/integrations/channex/webhooks.ts'

const { values } = parseArgs({ options: {
  env: { type: 'string' },
  apply: { type: 'boolean', default: false },
}, strict: true })
if (values.env !== 'production' && values.env !== 'staging') throw new Error('Pass --env production or --env staging.')

const config = unstable_readConfig({ config: 'wrangler.toml', env: values.env === 'production' ? undefined : values.env }, { hideWarnings: true })
const baseUrl = config.vars.CHANNEX_BASE_URL
const origin = config.vars.BETTER_AUTH_URL
if (typeof baseUrl !== 'string' || !baseUrl) throw new Error(`wrangler.toml has no CHANNEX_BASE_URL for ${values.env}`)
if (typeof origin !== 'string' || !origin) throw new Error(`wrangler.toml has no BETTER_AUTH_URL for ${values.env}`)
const apiKey = process.env.CHANNEX_API_KEY?.trim()
const secret = process.env.CHANNEX_WEBHOOK_SECRET?.trim()
if (!apiKey) throw new Error(`CHANNEX_API_KEY is required: the key of the Channex account at ${baseUrl}`)
if (!secret) throw new Error(`CHANNEX_WEBHOOK_SECRET is required: the secret the ${values.env} Worker holds for ${baseUrl}`)

const env = { CHANNEX_BASE_URL: baseUrl, CHANNEX_API_KEY: apiKey }
try {
  const results = await ensureChannexWebhooks(env, { origin, secret }, values.apply)
  for (const result of results) {
    console.log(`${baseUrl} ${result.propertyId ?? 'global'} → ${origin}: ${result.action}${result.id ? ` ${result.id}` : ''}`)
    for (const difference of result.differences) console.log(`  ${difference}`)
  }
  process.exitCode = results.some(result => result.action === 'would_create' || result.action === 'would_update') ? 1 : 0
} catch (error) {
  if (!(error instanceof ChannexError)) throw error
  console.error(`${error.data.code} (Channex HTTP ${error.providerStatus})`)
  process.exitCode = 1
}
