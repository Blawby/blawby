import { HTTPError } from 'nitro'
import type { ClaimedRoute } from '~/build/claimed-public-routes'
import { executeBatch, queryAll, type BatchQuery, type DbClient } from '~/server/db'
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

/** A business's redirects and gone paths, in path order. */
export function redirectsQuery(organizationId: string | { sql: string }): BatchQuery {
  return { query: `SELECT id, from_path, to_path, status_code, behavior, locale, created_at
    FROM organization_redirects WHERE organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql} AND behavior IN ('redirect', 'gone') ORDER BY from_path, locale`,
    params: typeof organizationId === 'string' ? [organizationId] : [] }
}

export async function listRedirects(db: DbClient, organizationId: string): Promise<SiteRedirect[]> {
  const { query, params } = redirectsQuery(organizationId)
  return queryAll<SiteRedirect>(db, query, params)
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

function resolveRedirectLocale(
  fromPath: string,
  sourceLocale: string,
  otherLocales: ReadonlySet<string>,
): { locale: string; pagePath: string } {
  const prefix = fromPath.split('/')[1] ?? ''
  if (prefix && otherLocales.has(prefix)) {
    return { locale: prefix, pagePath: normalizeTenantPagePath(fromPath.slice(prefix.length + 1) || '/') }
  }
  return { locale: sourceLocale, pagePath: fromPath }
}

export interface SlugRenamePair {
  locale: string
  oldPath: string
  newPath: string
}

/**
 * Builds atomic batch queries for one or more slug/path renames:
 * - reclaims `newPath` if an old redirect sat at `from_path = newPath`
 * - collapses chains (`A -> oldPath` becomes `A -> newPath`)
 * - records `oldPath -> newPath` (301, source = 'rename')
 * - invalidates the public resource cache
 */
export function prepareSlugRenameRedirects(input: {
  organizationId: string
  pairs: readonly SlugRenamePair[]
  now?: string
}): BatchQuery[] {
  const now = input.now ?? new Date().toISOString()
  const queries: BatchQuery[] = []
  const seen = new Set<string>()
  for (const pair of input.pairs) {
    const oldPath = sitePath(pair.oldPath, 'oldPath')
    const newPath = sitePath(pair.newPath, 'newPath')
    if (oldPath === newPath) continue
    const key = `${pair.locale}:${oldPath}`
    if (seen.has(key)) continue
    seen.add(key)
    queries.push(
      {
        query: 'DELETE FROM organization_redirects WHERE organization_id = ? AND locale = ? AND from_path = ?',
        params: [input.organizationId, pair.locale, newPath],
      },
      {
        query: `UPDATE organization_redirects SET to_path = ?, updated_at = ?
          WHERE organization_id = ? AND behavior = 'redirect' AND to_path = ?`,
        params: [newPath, now, input.organizationId, oldPath],
      },
      {
        query: `INSERT INTO organization_redirects (id, organization_id, locale, from_path, to_path, status_code, behavior, source, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 301, 'redirect', 'rename', ?, ?)
          ON CONFLICT(organization_id, locale, from_path) DO UPDATE SET
            to_path = excluded.to_path,
            status_code = 301,
            behavior = 'redirect',
            source = 'rename',
            updated_at = excluded.updated_at`,
        params: [crypto.randomUUID(), input.organizationId, pair.locale, oldPath, newPath, now, now],
      },
    )
  }
  if (queries.length > 0) {
    queries.push(publicResourceCacheInvalidationQuery(input.organizationId, 'slug_renamed'))
  }
  return queries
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
  const sourceLocale = await getSourceLocale(db, organizationId)
  const otherLocales = new Set((await queryAll<{ locale: string }>(db, 'SELECT locale FROM organization_locales WHERE organization_id = ? AND is_source = 0', [organizationId])).map(row => row.locale))
  const resolved = planned.map((row) => ({
    ...row,
    ...resolveRedirectLocale(row.from_path, sourceLocale, otherLocales),
  }))
  const fromPaths = resolved.map(row => row.from_path)
  const pagePaths = [...new Set(resolved.map(row => row.pagePath))]
  const [stored, pages, articles] = await Promise.all([
    queryAll<{ locale: string; from_path: string; to_path: string | null }>(db, 'SELECT locale, from_path, to_path FROM organization_redirects WHERE organization_id = ?', [organizationId]),
    // A page or article in each language, at its source document's path or slug.
    queryAll<{ locale: string; path: string; title: string }>(db, `SELECT d.locale, root.path, d.title FROM content_documents d
      JOIN content_documents root ON root.id = COALESCE(d.root_id, d.id) AND root.row_role = 'root'
      WHERE d.organization_id = ? AND d.kind = 'page' AND d.row_role IN ('root', 'representation')
        AND root.path IN (SELECT value FROM json_each(?))`, [organizationId, JSON.stringify(pagePaths)]),
    queryAll<{ locale: string; slug: string; title: string; collection: string | null }>(db, `SELECT d.locale, root.slug, d.title, json_extract(root.metadata_json, '$.collection') AS collection
      FROM content_documents d
      JOIN content_documents root ON root.id = COALESCE(d.root_id, d.id) AND root.row_role = 'root'
      WHERE d.organization_id = ? AND d.kind = 'article' AND d.row_role IN ('root', 'representation') AND root.status = 'published'
        AND root.slug IN (SELECT value FROM json_each(?))`, [organizationId, JSON.stringify(fromPaths.map(path => path.split('/').at(-1)))]),
  ])
  const storedFrom = new Set(stored.map(row => `${row.locale}:${row.from_path}`))
  const storedTo = new Set(stored.flatMap(row => row.to_path ? [`${resolveRedirectLocale(row.to_path, sourceLocale, otherLocales).locale}:${row.to_path}`] : []))
  const batchFrom = new Set(resolved.map(row => `${row.locale}:${row.from_path}`))
  const seen = new Set<string>()
  resolved.forEach((row, index) => {
    const label = `redirects[${index}]`
    const fromKey = `${row.locale}:${row.from_path}`
    if (seen.has(fromKey)) conflict(`${label}.from_path ${row.from_path} appears twice in this batch`)
    seen.add(fromKey)
    if (storedFrom.has(fromKey)) conflict(`${label}.from_path ${row.from_path} already has a redirect`)
    const page = pages.find(candidate => candidate.locale === row.locale && candidate.path === row.pagePath)
    if (page) conflict(`${label}.from_path ${row.from_path} is the page "${page.title}"; a redirect there would never run`)
    if (isCareerJobPath(row.pagePath)) conflict(`${label}.from_path ${row.from_path} is reserved for Careers listings`)
    const article = articles.find((candidate) => {
      if (candidate.locale !== row.locale) return false
      const prefix = ARTICLE_COLLECTIONS[(candidate.collection ?? 'blog') as keyof typeof ARTICLE_COLLECTIONS]?.pathPrefix
      return prefix ? `${prefix}/${candidate.slug}` === row.pagePath : false
    })
    if (article) conflict(`${label}.from_path ${row.from_path} is the published article "${article.title}"`)
    if (isClaimedPublicPath(input.claims, row.pagePath)) conflict(`${label}.from_path ${row.from_path} is served by a built-in page of the site`)
    if (row.to_path) {
      const targetLocale = resolveRedirectLocale(row.to_path, sourceLocale, otherLocales).locale
      const toKey = `${targetLocale}:${row.to_path}`
      if (storedFrom.has(toKey) || batchFrom.has(toKey)) conflict(`${label}.to_path ${row.to_path} is itself redirected; point to its final destination`)
    }
    if (storedTo.has(fromKey)) conflict(`${label}.from_path ${row.from_path} is where another redirect points; redirect that one to the final destination instead`)
  })
  const now = new Date().toISOString()
  const ids = resolved.map(() => crypto.randomUUID())
  try {
    await executeBatch(db, [
      ...resolved.map((row, index) => ({
        query: `INSERT INTO organization_redirects (id, organization_id, locale, from_path, to_path, status_code, behavior, source, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
        params: [ids[index], organizationId, row.locale, row.from_path, row.to_path, row.status_code, row.behavior, now, now],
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
