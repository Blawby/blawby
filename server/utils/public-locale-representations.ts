import { RESOURCE_LOCALIZATIONS_SQL } from '~/shared/content-registries'
import { HTTPError } from 'nitro'
import type { CloudflareEnv } from '~/server/utils/auth'
import { queryAll, type BatchQuery, type DbClient } from '~/server/db'
import { getPersistedSourceLocale, type OrganizationLocaleRecord } from '~/server/utils/localization'
import { platformLocale } from '~/shared/platform-locales'
import type { LocalizedResourceType } from '~/server/utils/localization-registry'
import { formatTenantLocalePath } from '~/utils/tenant-locale-path'
import { tenantBlogPostPath } from '~/utils/tenant-blog-route'
import { articleCollectionOf } from '~/server/utils/content/publishing'
import { postPublicPath } from '~/server/utils/post-slugs'
import type { PublicLocaleRepresentation } from '~/utils/public-resource-contracts'

interface RepresentationInput {
  organizationId: string
  sourcePath: string
  resource?: { type: LocalizedResourceType; id: string; routeSuffix?: string }
  documentId?: string
  publishedLocaleRoute?: boolean
  publishedLocales?: readonly string[]
  sourceLocale?: OrganizationLocaleRecord
  candidates?: LocalizedRouteCandidate[]
}

/** A language the source is published in; its route is the source path in that language. */
export interface LocalizedRouteCandidate { locale: string }

export function publicResourceLocaleQuery(
  organizationId: string | { sql: string }, type: LocalizedResourceType, id: string | { sql: string; params: unknown[] },
): BatchQuery {
  return { query: `
    SELECT rl.locale FROM ${RESOURCE_LOCALIZATIONS_SQL} rl
    JOIN organization_locales sl ON sl.organization_id = rl.organization_id AND sl.locale = rl.locale
    WHERE rl.organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql}
      AND rl.resource_type = ? AND rl.resource_id = ${typeof id === 'string' ? '?' : id.sql}
      AND sl.status = 'published'
    ORDER BY rl.locale
  `, params: [...(typeof organizationId === 'string' ? [organizationId] : []), type, ...(typeof id === 'string' ? [id] : id.params)] }
}

export function publicDocumentLocaleQuery(organizationId: string | { sql: string }, documentId: string | { sql: string }): BatchQuery {
  return { query: `
    SELECT v.locale FROM content_documents v
      JOIN organization_locales sl ON sl.organization_id = v.organization_id AND sl.locale = v.locale
     WHERE v.organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql}
       AND v.root_id = ${typeof documentId === 'string' ? '?' : documentId.sql}
       AND v.row_role = 'representation' AND sl.status = 'published'
     ORDER BY v.locale
  `, params: [...(typeof organizationId === 'string' ? [organizationId] : []), ...(typeof documentId === 'string' ? [documentId] : [])] }
}

export async function resolvePublicLocalizationSourcePath(
  db: DbClient,
  organizationId: string,
  resource: { type: LocalizedResourceType; id: string },
): Promise<string> {
  let sourcePath: string | null = null
  if (resource.type === 'business_location') {
    const [row] = await queryAll<{ slug: string }>(db, 'SELECT slug FROM business_locations WHERE organization_id = ? AND id = ? LIMIT 1', [organizationId, resource.id])
    sourcePath = row ? `/locations/${row.slug}` : null
  }
  // A Product's route is not resolved here: it runs through a location that
  // offers it, and a Product offered at two locations has two routes. The
  // caller passes the one it is rendering.

  if (sourcePath) return sourcePath
  throw new HTTPError({
    statusCode: 500,
    statusMessage: 'Localized resource source route is missing',
    data: { resource_type: resource.type, resource_id: resource.id },
  })
}

/** A root document's public path in its source language: a page's path, an article's or post's slug route. */
export function documentSourcePath(root: { id: string; kind: string; path: string | null; slug: string | null; collection: string | null }): string {
  if (root.kind === 'page' && root.path) return root.path
  if (root.kind === 'social_post') return postPublicPath(root.slug ?? root.id)
  if (root.kind === 'article' && root.slug) return tenantBlogPostPath(root.slug, articleCollectionOf(root.collection))
  throw new HTTPError({ statusCode: 500, statusMessage: 'Document source route is missing', data: { document_id: root.id } })
}

export async function resolvePublicDocumentSourcePath(db: DbClient, organizationId: string, documentId: string): Promise<string> {
  const [row] = await queryAll<{ id: string; kind: string; path: string | null; slug: string | null; collection: string | null }>(db, `
    SELECT d.id, d.kind, d.path, d.slug, (d.metadata_json ->> '$.collection') AS collection
      FROM content_documents d
     WHERE d.organization_id = ? AND d.id = ? AND d.row_role = 'root' LIMIT 1`, [organizationId, documentId])
  if (!row) throw new HTTPError({ statusCode: 500, statusMessage: 'Document source route is missing', data: { document_id: documentId } })
  return documentSourcePath(row)
}

export async function listPublicResourceLocaleRepresentations(
  env: CloudflareEnv,
  db: DbClient,
  input: Omit<RepresentationInput, 'sourcePath' | 'resource'> & { resource: { type: LocalizedResourceType; id: string; routeSuffix?: string } },
): Promise<PublicLocaleRepresentation[]> {
  return listPublicLocaleRepresentations(env, db, {
    ...input,
    sourcePath: `${await resolvePublicLocalizationSourcePath(db, input.organizationId, input.resource)}${input.resource.routeSuffix ?? ''}`,
  })
}

export async function listPublicLocaleRepresentations(
  _env: CloudflareEnv,
  db: DbClient,
  input: RepresentationInput,
): Promise<PublicLocaleRepresentation[]> {
  const sourceLocale = input.sourceLocale ?? await getPersistedSourceLocale(db, input.organizationId)
  const sourceCatalog = platformLocale(sourceLocale.locale)
  if (!sourceCatalog) throw new HTTPError({ statusCode: 500, statusMessage: 'Organization primary language catalog is unavailable' })
  const representations: PublicLocaleRepresentation[] = [{
    locale: sourceLocale.locale,
    label: sourceCatalog.label,
    route_path: input.sourcePath,
    source: 'source',
  }]
  // Every translation is at its source path in its own language.
  const query = input.resource ? publicResourceLocaleQuery(input.organizationId, input.resource.type, input.resource.id)
    : input.documentId ? publicDocumentLocaleQuery(input.organizationId, input.documentId) : null
  const candidates: LocalizedRouteCandidate[] = input.candidates ?? (query
    ? await queryAll<LocalizedRouteCandidate>(db, query.query, query.params)
    : input.publishedLocaleRoute
      ? input.publishedLocales?.filter(locale => locale !== sourceLocale.locale).map(locale => ({ locale }))
        ?? await queryAll<LocalizedRouteCandidate>(db, `
          SELECT sl.locale FROM organization_locales sl
           WHERE sl.organization_id = ? AND sl.locale <> ? AND sl.status = 'published'
           ORDER BY sl.locale
        `, [input.organizationId, sourceLocale.locale])
      : [])

  for (const candidate of candidates) {
    const catalog = platformLocale(candidate.locale)
    if (!catalog) continue
    representations.push({
      locale: candidate.locale,
      label: catalog.label,
      route_path: formatTenantLocalePath(input.sourcePath, candidate.locale, sourceLocale.locale),
      source: 'localized',
    })
  }
  return representations
}
