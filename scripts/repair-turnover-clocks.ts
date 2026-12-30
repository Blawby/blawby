// Scoped repair for automatic cleans written before arrivals were resolved
// from reservation nights. A dry run reads the same plan that an apply writes.
import { parseArgs } from 'node:util'
import { Miniflare } from 'miniflare'
import { startRemoteProxySession, unstable_readConfig } from 'wrangler'
import { executeBatch, type DbClient } from '../server/db/index.ts'
import { turnoverClockQueries } from '../server/domain/cleaner-jobs.ts'

const { values } = parseArgs({
  options: { 'organization-id': { type: 'string' }, 'product-id': { type: 'string' }, apply: { type: 'boolean' } },
  strict: true,
})
const organizationId = values['organization-id']
const productId = values['product-id']
if (!organizationId || !productId) throw new Error('Pass the organization and home IDs.')

const config = unstable_readConfig({ config: 'wrangler.toml', env: 'staging', hideWarnings: true })
const database = config.d1_databases.find((binding: { binding: string }) => binding.binding === 'DB')
if (!database?.database_id || database.database_name !== 'blawby-staging-v32h-c') throw new Error('The staging database binding does not match.')
const session = await startRemoteProxySession({ DB: { type: 'd1', database_id: database.database_id } })
const runtime = new Miniflare({
  workers: [{
    dev: { remoteProxyConnectionString: session.remoteProxyConnectionString },
    config: {
      name: 'repair-turnover-clocks',
      compatibilityDate: config.compatibility_date ?? '2024-11-01',
      manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
      env: { DB: { type: 'd1', id: database.database_id, dev: { remote: true } } },
    },
  }],
})
try {
  const db = await runtime.getD1Database('DB') as unknown as DbClient
  const change = { productId }
  const plan = await turnoverClockQueries(db, organizationId, change, new Date().toISOString())
  if (values.apply && plan.tasks.length) {
    await executeBatch(db, plan.queries, { operation: 'Repair automatic clean deadlines and warnings' })
    const remaining = await turnoverClockQueries(db, organizationId, change, new Date().toISOString())
    if (remaining.tasks.length) throw new Error('One or more clean deadlines changed during verification. Read the repair plan again.')
  }
  console.log(JSON.stringify({ applied: Boolean(values.apply), candidates: plan.tasks.map(task => ({ starts_at: task.starts_at, due_at: task.due_at })) }))
} finally {
  await runtime.dispose()
  await session.dispose()
}
