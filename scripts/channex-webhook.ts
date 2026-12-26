/**
 * Verifies, and with --apply registers, Blawby's webhook in a Channex account:
 * callback <BETTER_AUTH_URL>/api/integrations/channex/webhook, every event the
 * handler takes (CHANNEX_WEBHOOK_EVENTS), and the Worker's webhook secret in
 * x-channex-webhook-secret. Repeating it over a matching webhook changes nothing.
 *
 *   CHANNEX_API_KEY=<key> CHANNEX_WEBHOOK_SECRET=<secret> \
 *     corepack yarn channex:webhook --env <staging|production> [--account transfer] [--apply]
 *
 * --env production: the global webhook of the account the production Worker
 * calls (wrangler.toml CHANNEX_BASE_URL). With --account transfer, the global
 * webhook of the account CHANNEX_PRODUCTION_ROUTE's properties were
 * transferred to; the key and secret are that route's api_key and webhook_secret.
 *
 * --env staging: staging shares its Channex account with production, so each
 * property connected in staging's database (product_channel_mappings) has its
 * own webhook. Channex documents deduplication for registrations that use
 * the same callback URL. Staging and production use different callbacks.
 *
 * The key and secret are read from the process environment: Cloudflare
 * secrets cannot be read back, and the secret must be the one the Worker holds.
 * Exits non-zero when a webhook is missing or differs and --apply was not
 * given, or when Channex does not list what --apply wrote.
 */
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { unstable_readConfig } from 'wrangler'
import { ChannexError, channexList, TRANSFER_CHANNEX_BASE_URL } from '../server/integrations/channex/client.ts'
import { ensureChannexWebhook } from '../server/integrations/channex/webhooks.ts'

const { values } = parseArgs({ options: {
  env: { type: 'string' },
  account: { type: 'string' },
  apply: { type: 'boolean', default: false },
}, strict: true })
if (values.env !== 'production' && values.env !== 'staging') throw new Error('Pass --env production or --env staging.')
if (values.account !== undefined && (values.account !== 'transfer' || values.env !== 'production')) throw new Error('--account transfer is the production Worker\'s second account; there is no other.')

const config = unstable_readConfig({ config: 'wrangler.toml', env: values.env === 'production' ? undefined : values.env }, { hideWarnings: true })
const baseUrl = values.account === 'transfer' ? TRANSFER_CHANNEX_BASE_URL : config.vars.CHANNEX_BASE_URL
const origin = config.vars.BETTER_AUTH_URL
if (typeof baseUrl !== 'string' || !baseUrl) throw new Error(`wrangler.toml has no CHANNEX_BASE_URL for ${values.env}`)
if (typeof origin !== 'string' || !origin) throw new Error(`wrangler.toml has no BETTER_AUTH_URL for ${values.env}`)
const apiKey = process.env.CHANNEX_API_KEY?.trim()
const secret = process.env.CHANNEX_WEBHOOK_SECRET?.trim()
if (!apiKey) throw new Error(`CHANNEX_API_KEY is required: the key of the Channex account at ${baseUrl}`)
if (!secret) throw new Error(`CHANNEX_WEBHOOK_SECRET is required: the secret the ${values.env} Worker holds for ${baseUrl}`)

/** The Channex properties connected in staging's database. */
function connectedProperties(): string[] {
  const output = execFileSync('corepack', ['yarn', 'wrangler', 'd1', 'execute', 'DB', '--env', 'staging', '--remote', '--json', '--command',
    "SELECT DISTINCT property_id FROM product_channel_mappings WHERE provider = 'channex' AND enabled = 1 ORDER BY property_id"], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const [result] = JSON.parse(output.slice(output.indexOf('[\n'))) as Array<{ results: Array<{ property_id: string }> }>
  if (!result) throw new Error('wrangler d1 execute returned no result')
  return result.results.map(row => row.property_id)
}

const env = { CHANNEX_BASE_URL: baseUrl, CHANNEX_API_KEY: apiKey }
const scopes = values.env === 'staging' ? connectedProperties() : [null]
if (!scopes.length) throw new Error('Staging has no connected Channex property to register a webhook for')
if (values.env === 'staging') {
  const properties = new Set((await channexList(env, '/properties', 'property')).map(property => property.id))
  const missing = scopes.filter(id => id !== null && !properties.has(id))
  if (missing.length) throw new Error(`Channex does not list ${missing.length} of ${scopes.length} connected staging properties in this account: ${missing.join(', ')}`)
}
const registered = await channexList(env, '/webhooks', 'webhook')
let outstanding = 0
const failed: string[] = []
for (const propertyId of scopes) {
  try {
    const result = await ensureChannexWebhook(env, { origin, secret, propertyId }, values.apply, registered)
    if (result.action === 'would_create' || result.action === 'would_update') outstanding += 1
    console.log(`${baseUrl} ${propertyId ?? 'global'} → ${origin}: ${result.action}${result.id ? ` ${result.id}` : ''}`)
    for (const difference of result.differences) console.log(`  ${difference}`)
  } catch (error) {
    const reason = error instanceof ChannexError ? `${error.data.code} (Channex HTTP ${error.providerStatus})`
      : error instanceof Error ? error.message : String(error)
    failed.push(`${propertyId ?? 'global'}: ${reason}`)
  }
}
for (const failure of failed) console.error(`failed ${failure}`)
process.exitCode = outstanding || failed.length ? 1 : 0
