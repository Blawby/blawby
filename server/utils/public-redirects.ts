import type { BatchQuery } from '~/server/db'

export interface PublicTenantRedirect {
  toPath: string | null
  statusCode: number | null
  behavior: string
}

export function publicTenantRedirectQuery(organization: string | { sql: string }, path: string) {
  const organizationSql = typeof organization === 'string' ? '?' : organization.sql
  return { query: `WITH request AS (
    SELECT ${organizationSql} AS organization_id, ? AS path, ? AS prefix
  ), route AS (
    SELECT r.organization_id, r.path, COALESCE(localized.locale, source.locale) AS locale,
      CASE WHEN localized.locale IS NULL THEN r.path
        ELSE COALESCE(NULLIF(substr(r.path, length(localized.locale) + 2), ''), '/') END AS page_path
    FROM request r
    JOIN organization_locales source ON source.organization_id = r.organization_id AND source.is_source = 1
    LEFT JOIN organization_locales localized ON localized.organization_id = r.organization_id
      AND localized.locale = r.prefix AND localized.is_source = 0 AND localized.status = 'published'
  )
  SELECT d.to_path AS toPath, d.status_code AS statusCode, d.behavior
    FROM route r JOIN organization_redirects d ON d.organization_id = r.organization_id AND d.locale = r.locale AND d.from_path = r.path
   WHERE NOT EXISTS (
     SELECT 1 FROM content_documents p JOIN content_documents root ON root.id = COALESCE(p.root_id, p.id) AND root.row_role = 'root'
      WHERE p.kind = 'page' AND p.row_role IN ('root','representation')
       AND p.organization_id = r.organization_id AND p.locale = r.locale AND root.path = r.page_path
   )
   LIMIT 1`, params: [...(typeof organization === 'string' ? [organization] : []), path, path.split('/')[1] ?? ''] }
}

/**
 * Blawby's own articles used to carry their category between the prefix and
 * the slug — /blog/{category}/{slug}, /docs/{category}/{slug}, and the same
 * shape for both markdown mirrors. They are addressed by slug now, so any URL
 * published under the old shape keeps working by dropping the segment that
 * stopped meaning anything. Listing the moved articles instead would go stale
 * the first time one is renamed. `/{blog,docs}/category/{slug}` is a category's
 * own page now, and no old category was named "category", so it is not one.
 */
const ARTICLE_CATEGORY_PATH = /^\/(blog|docs|blog-md|docs-md)\/(?!category\/)[^/]+\/([^/]+)$/

export function articlePathWithoutCategory(pathname: string): string | null {
  const match = ARTICLE_CATEGORY_PATH.exec(pathname)
  return match ? `/${match[1]}/${match[2]}` : null
}

/** Blawby's own redirect rows, by the address an old categorized article URL shortens to. */
export function platformRedirectQuery(organization: string | { sql: string }, pathname: string): BatchQuery {
  const id = typeof organization === 'string' ? '?' : organization.sql
  return { query: `SELECT to_path FROM organization_redirects
    WHERE organization_id = ${id} AND locale = (SELECT locale FROM organization_locales WHERE organization_id = ${id} AND is_source = 1) AND from_path = ? AND behavior = 'redirect' LIMIT 1`,
  params: [...typeof organization === 'string' ? [organization, organization] : [], articlePathWithoutCategory(pathname) ?? pathname] }
}

/** A path segment as its route reads it. A stale link can carry anything; one percent-decoding rejects is not a slug we ever issued. */
export function decodedSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

/** The offering an old location-scoped product address names, when its page is now the site's own; none for any other path. */
export function retiredProductQuery(organization: string | { sql: string }, path: string): BatchQuery[] {
  const moved = /^\/locations\/[^/]+\/(?:products|menu)\/([^/]+)$/.exec(path)
  if (!moved) return []
  const slug = decodedSegment(moved[1]!)
  if (slug === null) return []
  // Product kind owns the route. A service can take bookings while retaining
  // its branch's product URL.
  return [{ query: `SELECT p.slug, p.kind FROM products p
      JOIN product_publications pp ON pp.product_id = p.id AND pp.organization_id = ${typeof organization === 'string' ? '?' : organization.sql} AND pp.published = 1
     WHERE p.slug = ? AND p.active = 1 AND p.kind IN ('experience', 'stay', 'item')
     LIMIT 1`, params: [...typeof organization === 'string' ? [organization] : [], slug] }]
}

/** The redirect rules a public page's URL is checked against before the page is read. */
export const publicRedirectQueries = (organization: string | { sql: string }, path: string, platform: boolean): BatchQuery[] =>
  platform ? [platformRedirectQuery(organization, path)] : [publicTenantRedirectQuery(organization, path), ...retiredProductQuery(organization, path)]
