import { getCookie, type HTTPEvent } from 'nitro/h3'
import { RESOURCE_LOCALIZATIONS_SQL } from '~/shared/content-registries'
import { HTTPError, type H3Event } from 'nitro'
import { oncePerRequest } from '~/server/utils/request-scope'
import { negotiatePlatformLocale, platformLocale, platformText } from '~/shared/platform-locales'
import { queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { localizationError } from '~/server/utils/localization-errors'
import type { LocalizedResourceType } from '~/server/utils/localization-registry'

export interface OrganizationLocaleRecord {
  id: string
  organization_id: string
  locale: string
  label: string | null
  is_source: boolean
  status: 'published' | 'disabled'
  created_at: string
  updated_at: string
}

interface OrganizationLocaleRow extends Omit<OrganizationLocaleRecord, 'is_source'> {
  is_source: number | boolean
}

interface OrganizationLanguageStateRow {
  locale_status: OrganizationLocaleRecord['status'] | null
}

export function canonicalizeLocale(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    localizationError(400, 'LOCALE_NOT_CANONICAL', 'Locale must be a canonical BCP 47 language tag')
  }
  try {
    const canonical = Intl.getCanonicalLocales(value.trim())
    if (canonical.length !== 1 || !canonical[0]) throw new RangeError('Expected one locale')
    return canonical[0]
  } catch {
    localizationError(400, 'LOCALE_NOT_CANONICAL', 'Locale must be a canonical BCP 47 language tag', { locale: value })
  }
}

/** The viewer's UI language: the chosen language, else the best supported Accept-Language match, else English. */
export function applicationLocale(event: HTTPEvent): string {
  const chosen = getCookie(event, 'blawby-language')
  let locale: string
  try {
    locale = chosen === undefined ? negotiatePlatformLocale(event.req.headers.get('accept-language')) : assertExactCanonicalLocale(chosen)
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    throw new HTTPError({ statusCode: 400, message: 'Accept-Language is not a list of language tags', data: { code: 'INVALID_LOCALE', field: 'accept-language' } })
  }
  if (!platformLocale(locale)) throw new HTTPError({ statusCode: 400, message: 'Unsupported application language', data: { code: 'INVALID_LOCALE', field: 'locale' } })
  return locale
}

export function assertExactCanonicalLocale(value: unknown): string {
  const canonical = canonicalizeLocale(value)
  if (value !== canonical) {
    localizationError(404, 'LOCALE_NOT_CANONICAL', 'Locale path must use the exact canonical language tag', {
      locale: value,
      canonical_locale: canonical,
    })
  }
  return canonical
}

export function sourceLocaleQuery(organizationId: string | { sql: string }): BatchQuery {
  return { query: `SELECT id, organization_id, locale, label, is_source, status, created_at, updated_at
      FROM organization_locales WHERE organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql} AND is_source = 1 ORDER BY id`,
    params: typeof organizationId === 'string' ? [organizationId] : [],
  }
}

export function sourceLocaleFromRows(organizationId: string, rows: unknown[]): OrganizationLocaleRecord {
  const source = rows.length === 1 ? rows[0] as OrganizationLocaleRow : null
  requireSourceLocale(organizationId, source?.locale ?? null, source?.status ?? null)
  return { ...source!, is_source: true }
}

export async function getPersistedSourceLocale(db: DbClient, organizationId: string): Promise<OrganizationLocaleRecord> {
  const { query, params } = sourceLocaleQuery(organizationId)
  return sourceLocaleFromRows(organizationId, await queryAll(db, query, params))
}

function publicTenantLocales(event: H3Event, organizationId: string) {
  const preloaded = event.context.tenantSourceLocaleRows as { organizationId: string; rows: unknown[]; published: string[] } | undefined
  return preloaded?.organizationId === organizationId ? preloaded : undefined
}

export function publicTenantLocaleNames(event: H3Event, organizationId: string) {
  return publicTenantLocales(event, organizationId)?.published
}

export function readPublicSourceLocale(event: H3Event, db: DbClient, organizationId: string, results?: unknown[]): Promise<OrganizationLocaleRecord> {
  const rows = results ?? publicTenantLocales(event, organizationId)?.rows
  return oncePerRequest(event, `public-source-locale:${organizationId}`, async () =>
    rows ? sourceLocaleFromRows(organizationId, rows) : getPersistedSourceLocale(db, organizationId))
}

export function requireSourceLocale(organizationId: string, locale: string | null, status: string | null): string {
  if (locale === null || status !== 'published' || !platformLocale(locale)) {
    throw new HTTPError({
      statusCode: 500,
      statusMessage: 'Organization source locale integrity check failed',
      data: { code: 'ORGANIZATION_SOURCE_LOCALE_INTEGRITY', organization_id: organizationId },
    })
  }
  return locale
}

export async function listOrganizationLocaleRecords(
  db: DbClient,
  organizationId: string,
): Promise<OrganizationLocaleRecord[]> {
  await getPersistedSourceLocale(db, organizationId)
  const rows = await queryAll<OrganizationLocaleRow>(db, `
    SELECT id, organization_id, locale, label, is_source, status, created_at, updated_at
      FROM organization_locales
     WHERE organization_id = ? 
     ORDER BY is_source DESC, locale ASC
  `, [organizationId])
  return rows.map(row => ({ ...row, is_source: Boolean(row.is_source) }))
}


export async function assertOrganizationLanguage(
  db: DbClient,
  organizationId: string,
  localeInput: unknown,
  // Authoring needs the language to exist; the public site needs it published.
  // One question, one query, and the caller says which answer it needs.
  requires: 'available' | 'exists' | 'published' = 'exists',
  sourceLocale?: OrganizationLocaleRecord,
): Promise<{ locale: string; source: boolean; status: OrganizationLocaleRecord['status'] | null}> {
  const locale = assertExactCanonicalLocale(localeInput)
  const catalog = platformLocale(locale)
  if (!catalog) localizationError(403, 'PLATFORM_LOCALE_UNAVAILABLE', 'The platform locale is unavailable', { locale })
  const source = sourceLocale ?? await getPersistedSourceLocale(db, organizationId)
  if (locale === source.locale) return { locale, source: true, status: source.status }
  const { query, params } = organizationLanguageQuery(organizationId, locale)
  return organizationLanguageFromRow(organizationId, locale, await queryFirst<OrganizationLanguageRow>(db, query, params), requires)
}

export type OrganizationLanguageRow = OrganizationLanguageStateRow & { organization_slug: string | null }
export const organizationLanguageQuery = (organizationId: string, locale: string): BatchQuery => ({ query: `
    SELECT sl.status AS locale_status, o.slug AS organization_slug
      FROM organization o
      LEFT JOIN organization_locales sl ON sl.organization_id = o.id AND sl.locale = ?
     WHERE o.id = ?
     LIMIT 1
  `, params: [locale, organizationId] })

export function organizationLanguageFromRow(organizationId: string, locale: string, row: OrganizationLanguageRow | null | undefined, requires: 'available' | 'exists' | 'published') {
  if (!row) localizationError(404, 'LOCALIZATION_NOT_FOUND', 'Organization was not found', { organization_id: organizationId })
  const satisfied = requires === 'available' || (requires === 'published' ? row.locale_status === 'published' : Boolean(row.locale_status))
  if (!satisfied) {
    localizationError(409, requires === 'published' ? 'LANGUAGE_NOT_PUBLISHED' : 'LANGUAGE_NOT_ENABLED',
      requires === 'published' ? 'This website language is not published.' : 'Add this website language before authoring its translations.', {
      organization_id: organizationId,
      locale,
      dashboard_url: row.organization_slug ? `/dashboard/${encodeURIComponent(row.organization_slug)}/website/preferences/localization` : null,
    })
  }
  return { locale, source: false, status: row.locale_status }
}

export async function assertPublicOrganizationLanguage(
  db: DbClient,
  organizationId: string,
  locale: string,
  sourceLocale?: OrganizationLocaleRecord,
) {
  try {
    return await assertOrganizationLanguage(db, organizationId, locale, 'published', sourceLocale)
  } catch (error) {
    const code = error instanceof HTTPError ? error.data?.code : null
    if (
      code === 'LANGUAGE_NOT_ENABLED'
      || code === 'LANGUAGE_NOT_PUBLISHED'
      || code === 'PLATFORM_LOCALE_UNAVAILABLE'
    ) {
      throw new HTTPError({ statusCode: 404, statusMessage: 'Localized route was not found' })
    }
    throw error
  }
}

export function readPublicOrganizationLanguage(
  event: H3Event,
  db: DbClient,
  organizationId: string,
  locale: string,
  source: OrganizationLocaleRecord,
) {
  return oncePerRequest(event, `public-language:${organizationId}:${locale}`, async () => {
    const published = publicTenantLocaleNames(event, organizationId)
    if (!published) return assertPublicOrganizationLanguage(db, organizationId, locale, source)
    const catalog = platformLocale(assertExactCanonicalLocale(locale))
    if (!catalog || (locale !== source.locale && !published.includes(locale))) {
      throw new HTTPError({ statusCode: 404, statusMessage: 'Localized route was not found' })
    }
    return { locale, source: locale === source.locale, status: 'published' as const }
  })
}

export function resourceLocalizationDeletionQueries(resourceType: LocalizedResourceType, resourceIds: BatchQuery, locale?: string): BatchQuery[] {
  const owners = `SELECT id FROM ${RESOURCE_LOCALIZATIONS_SQL} WHERE resource_type = ? AND resource_id IN (${resourceIds.query})${locale === undefined ? '' : ' AND locale = ?'}`
  const params = [resourceType, ...(resourceIds.params ?? []), ...(locale === undefined ? [] : [locale])]
  return [
    { query: `DELETE FROM content_documents WHERE id IN (${owners})`, params },
  ]
}

/** What the translation editor says, in the reader's language: it is the same for every record that can be translated. */
function translationLabels(locale: string): Record<string, string> {
  const text = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  return {
    open: text('translations'), title: text('translate_value_1', { value_1: '{label}' }), source: text('value_1_is_the_source_language', { value_1: '{language}' }), language: text('language'),
    choose: text('choose_a_language'), private: text('not_published_saving_this_translation_keeps_the_language_private'), unpublished: text('not_published_ec3772'),
    loading_languages: text('loading_languages'), loading: text('loading_translation'), none: text('add_another_language_in_languages_before_translating_this_content'),
    manage: text('manage_languages'), list_hint: text('one_item_per_line'), view_source: text('view_value_1_text', { value_1: '{language}' }), reload: text('use_saved_translation'),
    cancel: text('cancel'), close: text('close'), save: text('save'), failed_languages: text('failed_to_load_organization_languages'), failed_load: text('failed_to_load_translation'), failed_save: text('failed_to_save_translation'),
  }
}

/** What a translatable document's translation editor says and where it saves, for the business `slug`: every document that can be translated carries it whole. */
export function translationControl(locale: string, slug: string) {
  return { labels: translationLabels(locale), endpoint: `/api/dashboard/localization?org=${encodeURIComponent(slug)}` }
}
