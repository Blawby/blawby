import type { APIRequestContext } from '@playwright/test'
import { z } from 'zod'
import { SEED_SUBDOMAINS } from './seed/manifest'
import type { SeedTenantKey } from '../../config/development-auth-fixtures'

const explorerDatabases = z.array(z.object({ name: z.string(), uuid: z.string().min(1) }))
const explorerQueries = z.array(z.object({
  success: z.literal(true),
  meta: z.record(z.string(), z.unknown()),
  results: z.object({ columns: z.array(z.string()), rows: z.array(z.array(z.unknown())) }),
}))

async function explorerResult<T>(url: URL, result: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, redirect: 'error' })
  if (!response.ok) throw new Error(`Local Explorer D1 request failed (${response.status}): ${await response.text()}`)
  return z.object({ success: z.literal(true), result }).parse(await response.json()).result
}

/** Send fixtures to the same local D1 service used by the running E2E Worker. */
export async function localSql(baseURL: string, command: string) {
  const local = new URL(baseURL)
  if (local.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(local.hostname)) throw new Error('E2E fixtures require local test data')
  const { unstable_splitSqlQuery } = await import('wrangler')
  const batch = unstable_splitSqlQuery(command).map(sql => ({ sql }))
  const databases = new URL('/cdn-cgi/local/explorer/api/d1/database', local)
  const bindings = await explorerResult(databases, explorerDatabases, {
    headers: { 'X-Miniflare-Explorer-No-Aggregate': 'true' },
  })
  const matches = bindings.filter(binding => binding.name === 'DB')
  if (matches.length !== 1) throw new Error('The E2E Worker must expose exactly one local DB binding')

  const query = new URL(`${databases.pathname}/${encodeURIComponent(matches[0]!.uuid)}/raw`, local)
  const results = await explorerResult(query, explorerQueries, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ batch }),
  })
  return results.map(({ results: { columns, rows }, ...result }) => ({
    ...result,
    results: rows.map(row => Object.fromEntries(columns.map((name, index) => [name, row[index]]))),
  }))
}

export function testBaseUrl() {
  const previewUrl = process.env.PLAYWRIGHT_PREVIEW_URL
  if (previewUrl) return previewUrl

  const port = Number(process.env.PLAYWRIGHT_PORT ?? 3000)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('PLAYWRIGHT_PORT must be a valid port')

  // Local E2E should target the webServer port explicitly instead of a stale
  // app domain from .env, otherwise tests can hit an unrelated process.
  return `http://localhost:${port}`
}

function tenantPreviewHeaders(subdomain: string): Record<string, string> {
  return { 'x-preview-tenant': subdomain }
}

/** A seeded business's public site: the local Worker, named by its subdomain header. */
export function seededSiteURL(_key: SeedTenantKey): string {
  return testBaseUrl().replace(/\/$/, '')
}

export function seededSiteHeaders(key: SeedTenantKey): Record<string, string> {
  return tenantPreviewHeaders(SEED_SUBDOMAINS[key])
}

/** Chromium navigates tenant subdomains. Node requests name the tenant on the local Worker. */
export function readLocalTenant(request: APIRequestContext, subdomain: string, target: URL | string, params?: Record<string, string | number | boolean>) {
  const url = new URL(testBaseUrl())
  const { pathname, search } = new URL(target, url)
  url.pathname = pathname
  url.search = search
  return request.get(url.href, { headers: tenantPreviewHeaders(subdomain), params })
}

export function devLoginHeaders(): Record<string, string> | undefined {
  const secret = process.env.E2E_DEV_ROUTE_SECRET ?? ''
  return secret ? { 'x-dev-route-secret': secret } : undefined
}
