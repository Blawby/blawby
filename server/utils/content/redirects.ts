import { HTTPError } from 'nitro'
import type { ClaimedRoute } from '~/build/claimed-public-routes'
import { executeBatch, queryAll, type DbClient } from '~/server/db'
import { badRequest } from '~/server/utils/api-response'
import { getSourceLocale } from '~/server/utils/organization-locales'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import { isCareerJobPath } from '~/shared/career-jobs'
import { isClaimedPublicPath } from '~/shared/tenant-page-paths'
import { ARTICLE_COLLECTIONS } from '~/utils/article-collections'
import { normalizeTenantPagePath } from '~/utils/tenant-page-blocks'

/**
 * A site's redirects: an old path that now answers 301 (or another redirect
 * status) to a new one, or 410 Gone. server/middleware/zz-redirects.ts serves
 * them; this module is the one writer, used by the dashboard and MCP alike.
 * Rows use the site's source locale.
 */

export const REDIRECT_STATUS_CODES = [301, 302, 307, 308] as const
export const REDIRECT_BEHAVIORS = ['redirect', 'gone'] as const
export const MAX_REDIRECTS_PER_BATCH = 100

export interface SiteRedirect {
  id: string
  from_path: string
  to_path: string | null
  status_code: number
  behavior: string
  locale: string
  created_at: string
}

interface PlannedRedirect { from_path: string; to_path: string | null; status_code: number; behavior: string }

const conflict = (message: string): never => { throw new HTTPError({ statusCode: 409, statusMessage: message }) }

export async function listRedirects(db: DbClient, organizationId: string): Promise<SiteRedirect[]> {
  return queryAll<SiteRedirect>(db, `SELECT id, from_path, to_path, status_code, behavior, locale, created_at
    FROM organization_redirects WHERE organization_id = ? AND behavior IN ('redirect', 'gone') ORDER BY from_path, locale`, [organizationId])
}

function sitePath(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) badRequest(`${label} is required`)
  const raw = (value as string).trim()
  if (!raw.startsWith('/') || /^\/[/\\]/.test(raw)) badRequest(`${label} must be a path on this site starting with /`)
  if (raw.includes('?') || raw.includes('#')) badRequest(`${label} may not contain a query string or fragment`)
  // The form a request's pathname arrives in: percent-encoded, dot segments resolved.
  return normalizeTenantPagePath(new URL(raw, 'https://site.invalid').pathname)
}

function planRow(value: unknown, index: number): PlannedRedirect {
  const label = `redirects[${index}]`
  if (!value || typeof value !== 'object' || Array.isArray(value)) badRequest(`${label} must be an object`)
  const row = value as Record<string, unknown>
  const unknownField = Object.keys(row).find(key => !['from_path', 'to_path', 'status_code', 'behavior'].includes(key))
  if (unknownField) badRequest(`${label}.${unknownField} is not a redirect field`)
  const behavior = row.behavior ?? 'redirect'
  if (!REDIRECT_BEHAVIORS.includes(behavior as typeof REDIRECT_BEHAVIORS[number])) badRequest(`${label}.behavior must be redirect or gone`)
  const status_code = row.status_code ?? 301
  if (!REDIRECT_STATUS_CODES.includes(status_code as typeof REDIRECT_STATUS_CODES[number])) badRequest(`${label}.status_code must be 301, 302, 307 or 308`)
  const from_path = sitePath(row.from_path, `${label}.from_path`)
  if (from_path === '/') badRequest(`${label}.from_path cannot be the home page`)
  if (behavior === 'gone') {
    if (row.to_path !== undefined && row.to_path !== null) badRequest(`${label}.to_path must be omitted when behavior is gone`)
    return { from_path, to_path: null, status_code: status_code as number, behavior }
  }
  const to_path = sitePath(row.to_path, `${label}.to_path`)
  if (to_path === from_path) badRequest(`${label}.to_path must differ from from_path`)
  return { from_path, to_path, status_code: status_code as number, behavior: behavior as string }
}

/**
 * Writes every redirect or none. Each row is checked before anything is
 * written; a refusal names the row and the reason. `claims` is the build's
 * route table (CLAIMED_PUBLIC_ROUTES).
 */
export async function createRedirects(db: DbClient, input: {
  organizationId: string
  redirects: unknown
  claims: readonly ClaimedRoute[]
}): Promise<SiteRedirect[]> {
  const { organizationId } = input
  if (!Array.isArray(input.redirects) || input.redirects.length < 1 || input.redirects.length > MAX_REDIRECTS_PER_BATCH) {
    badRequest(`redirects must contain 1 to ${MAX_REDIRECTS_PER_BATCH} rows`)
  }
  const planned = (input.redirects as unknown[]).map(planRow)
  const locale = await getSourceLocale(db, organizationId)
  // Rows are the source language's; a path under another language's prefix is looked up in that language and would never match.
  const otherLocales = new Set((await queryAll<{ locale: string }>(db, 'SELECT locale FROM organization_locales WHERE organization_id = ? AND is_source = 0', [organizationId])).map(row => row.locale))
  planned.forEach((row, index) => {
    if (otherLocales.has(row.from_path.split('/')[1] ?? '')) badRequest(`redirects[${index}].from_path ${row.from_path} is under the /${row.from_path.split('/')[1]} language prefix; redirects are for the source language`)
  })
  const fromPaths = planned.map(row => row.from_path)
  const [stored, pages, articles] = await Promise.all([
    queryAll<{ from_path: string; to_path: string | null }>(db, 'SELECT from_path, to_path FROM organization_redirects WHERE organization_id = ? AND locale = ?', [organizationId, locale]),
    queryAll<{ path: string; title: string }>(db, `SELECT path, title FROM content_documents
      WHERE organization_id = ? AND locale = ? AND kind = 'page' AND row_role IN ('root', 'representation')
        AND path IN (SELECT value FROM json_each(?))`, [organizationId, locale, JSON.stringify(fromPaths)]),
    queryAll<{ slug: string; title: string; collection: string | null }>(db, `SELECT slug, title, json_extract(metadata_json, '$.collection') AS collection FROM content_documents
      WHERE organization_id = ? AND locale = ? AND kind = 'article' AND row_role = 'root' AND status = 'published'
        AND slug IN (SELECT value FROM json_each(?))`, [organizationId, locale, JSON.stringify(fromPaths.map(path => path.split('/').at(-1)))]),
  ])
  const storedFrom = new Set(stored.map(row => row.from_path))
  const storedTo = new Set(stored.flatMap(row => row.to_path ? [row.to_path] : []))
  const batchFrom = new Set(fromPaths)
  const seen = new Set<string>()
  planned.forEach((row, index) => {
    const label = `redirects[${index}]`
    if (seen.has(row.from_path)) conflict(`${label}.from_path ${row.from_path} appears twice in this batch`)
    seen.add(row.from_path)
    if (storedFrom.has(row.from_path)) conflict(`${label}.from_path ${row.from_path} already has a redirect`)
    const page = pages.find(candidate => candidate.path === row.from_path)
    if (page) conflict(`${label}.from_path ${row.from_path} is the page "${page.title}"; a redirect there would never run`)
    if (isCareerJobPath(row.from_path)) conflict(`${label}.from_path ${row.from_path} is reserved for Careers listings`)
    const article = articles.find(candidate => `${ARTICLE_COLLECTIONS[(candidate.collection ?? 'blog') as keyof typeof ARTICLE_COLLECTIONS]?.pathPrefix}/${candidate.slug}` === row.from_path)
    if (article) conflict(`${label}.from_path ${row.from_path} is the published article "${article.title}"`)
    if (isClaimedPublicPath(input.claims, row.from_path)) conflict(`${label}.from_path ${row.from_path} is served by a built-in page of the site`)
    if (row.to_path && (storedFrom.has(row.to_path) || batchFrom.has(row.to_path))) conflict(`${label}.to_path ${row.to_path} is itself redirected; point to its final destination`)
    if (storedTo.has(row.from_path)) conflict(`${label}.from_path ${row.from_path} is where another redirect points; redirect that one to the final destination instead`)
  })
  const now = new Date().toISOString()
  const ids = planned.map(() => crypto.randomUUID())
  try {
    await executeBatch(db, [
      ...planned.map((row, index) => ({
        query: `INSERT INTO organization_redirects (id, organization_id, locale, from_path, to_path, status_code, behavior, source, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
        params: [ids[index], organizationId, locale, row.from_path, row.to_path, row.status_code, row.behavior, now, now],
      })),
      publicResourceCacheInvalidationQuery(organizationId, 'redirects_created'),
    ], { operation: 'Create redirects' })
  } catch (error) {
    if (/UNIQUE constraint failed: organization_redirects/.test(String(error))) conflict('One of these paths was redirected meanwhile. Reload and try again.')
    throw error
  }
  return queryAll<SiteRedirect>(db, `SELECT id, from_path, to_path, status_code, behavior, locale, created_at
    FROM organization_redirects WHERE organization_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY from_path`, [organizationId, JSON.stringify(ids)])
}

export async function deleteRedirect(db: DbClient, input: { organizationId: string; redirectId: string }): Promise<{ id: string; from_path: string }> {
  const [deleted] = await executeBatch(db, [
    { query: `DELETE FROM organization_redirects WHERE id = ? AND organization_id = ? AND behavior IN ('redirect', 'gone') RETURNING id, from_path`, params: [input.redirectId, input.organizationId] },
    publicResourceCacheInvalidationQuery(input.organizationId, 'redirect_deleted', { query: 'changes() > 0', params: [] }),
  ], { operation: 'Delete redirect' })
  const row = (deleted?.results as Array<{ id: string; from_path: string }> | undefined)?.[0]
  if (!row) throw new HTTPError({ statusCode: 404, statusMessage: 'Redirect not found' })
  return row
}
