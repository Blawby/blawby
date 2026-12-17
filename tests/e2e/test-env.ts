import { execFileSync } from 'node:child_process'
import type { APIRequestContext } from '@playwright/test'
import { SEED_SUBDOMAINS } from './seed/manifest'
import type { SeedTenantKey } from '../../config/development-auth-fixtures'

export function localSql(baseURL: string, command: string) {
  const local = new URL(baseURL)
  if (!['localhost', '127.0.0.1'].includes(local.hostname)) throw new Error('E2E fixtures require local test data')
  return execFileSync('corepack', ['yarn', 'wrangler', 'd1', 'execute', 'DB', '--local', '--yes', '--json', '--env', 'e2e',
    '--persist-to', `.wrangler/e2e-state-${local.port}`, '--command', command], { stdio: 'pipe' })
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
