import { localePath } from '~/utils/tenant-locale-path'
import type { H3Event } from 'nitro'
import { cloudflareEnv } from '~/server/utils/api-response'
import { queryAll, type DbClient } from '~/server/db'
import { hasPublicLocationPages, isPublicLocationPath, resolvePublicSite } from '~/utils/site-routing'
import { TENANT_TYPES } from '~/server/utils/tenant-routing'
import { definePlugin } from 'nitro';

function pathFromLoc(input: unknown) {
  const loc = typeof input === 'string'
    ? input
    : input && typeof input === 'object' && 'loc' in input
      ? (input as { loc?: unknown }).loc
      : input && typeof input === 'object' && 'url' in input
        ? (input as { url?: unknown }).url
        : ''
  if (typeof loc !== 'string') return ''
  if (loc.startsWith('/')) return loc
  try {
    return new URL(loc).pathname
  } catch {
    return ''
  }
}

async function publishedTenantSitemapScope(db: DbClient | undefined, organizationId: string | undefined) {
  const paths = new Set<string>(), locales = new Set<string>()
  if (!db || !organizationId) return { paths, locales }
  // A page in each published language, at its source page's path in that language.
  const rows = await queryAll<{ path: string | null; locale: string; is_source: number }>(db, `
    SELECT l.locale, l.is_source, root.path
      FROM organization_locales l LEFT JOIN content_documents d ON d.organization_id = l.organization_id AND d.locale = l.locale
        AND d.kind = 'page' AND d.row_role IN ('root','representation')
      LEFT JOIN content_documents root ON root.id = COALESCE(d.root_id, d.id) AND root.row_role = 'root'
     WHERE l.organization_id = ? AND l.status = 'published'
  `, [organizationId])
  for (const row of rows) {
    if (!row.is_source) locales.add(row.locale)
    const path = row.path && (row.is_source ? row.path : localePath(row.path, row.locale))
    if (path) paths.add(path === '/' ? '/' : path.replace(/\/$/, ''))
  }
  return { paths, locales }
}

function isAllowedTenantPath(event: H3Event, path: string, scope: { paths: Set<string>; locales: Set<string> }) {
  const site = resolvePublicSite({
    themeId: event.context.themeId as string | null | undefined,
  })
  const exactPaths = new Set(site.sitemap.exactPaths)
  const normalized = path === '/' ? '/' : path.replace(/\/$/, '')
  const locale = normalized.split('/')[1] ?? ''
  const route = scope.locales.has(locale) ? normalized.slice(locale.length + 1) || '/' : normalized
  const organization = event.context.organization as { vertical?: string | null } | undefined
  if (!hasPublicLocationPages(organization?.vertical) && isPublicLocationPath(route)) return false
  if (scope.paths.has(normalized)) return true
  return exactPaths.has(route) || site.sitemap.dynamicPrefixes.some(prefix => route.startsWith(prefix))
}

export default definePlugin((nitroApp) => {
  const filterTenantUrls = async <T>(ctx: { event: H3Event; urls: T[] }) => {
    if (ctx.event.context.tenantType !== TENANT_TYPES.TENANT) return
    const env = cloudflareEnv(ctx.event)
    const scope = await publishedTenantSitemapScope(env.db, ctx.event.context.organizationId as string | undefined)
    ctx.urls = ctx.urls.filter((url) => isAllowedTenantPath(ctx.event, pathFromLoc(url), scope))
  }

  nitroApp.hooks.hook('sitemap:input', async (ctx) => {
    await filterTenantUrls(ctx)
  })

  nitroApp.hooks.hook('sitemap:resolved', async (ctx) => {
    await filterTenantUrls(ctx)
  })
})
