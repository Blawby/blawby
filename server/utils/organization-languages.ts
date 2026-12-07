import { parseSiteNavigation } from '~/utils/site-navigation'
import { prepareOrganizationLocalizationProgress } from '~/server/utils/organization-localization-opportunities'
import { RESOURCE_LOCALIZATIONS_SQL } from '~/shared/content-registries'
import { PLATFORM_LOCALES, platformLocale } from '~/shared/platform-locales'
import { prepareContentDocumentDeletion } from '~/server/utils/content/documents'
import { getPublishedTenantPage } from '~/server/utils/content/pages'
import { execute, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import type { CloudflareEnv } from '~/server/utils/auth'
import { assertOrganizationLanguage, canonicalizeLocale, getPersistedSourceLocale, sourceLocaleFromRows } from '~/server/utils/localization'
import { localizationError } from '~/server/utils/localization-errors'
import { validateLocalizedValues } from '~/server/utils/localization-registry'
import { isLegalPracticeSite } from '~/utils/site-routing'

interface OrganizationLanguageRow {
  id: string
  locale: string
  status: 'published' | 'disabled'
  activated_at: string | null
  disabled_at: string | null
  is_source: number
}

async function loadLanguage(db: DbClient, organizationId: string, locale: string) {
  return await queryFirst<OrganizationLanguageRow>(db, `
    SELECT id, locale, status, activated_at, disabled_at, is_source FROM organization_locales
     WHERE organization_id = ?  AND locale = ?
  `, [organizationId, locale])
}

/** A new language remains private while its content is authored. */
export async function addOrganizationLanguage(
  db: DbClient, _env: CloudflareEnv,
  input: { organizationId: string; locale: unknown },
) {
  const language = await assertOrganizationLanguage(db, input.organizationId, canonicalizeLocale(input.locale), 'available')
  const { locale } = language
  if (language.source) return loadLanguage(db, input.organizationId, locale)
  const catalog = platformLocale(locale)!
  const now = new Date().toISOString()
  await execute(db, `
    INSERT INTO organization_locales (id, organization_id, locale, label, is_source, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 0, 'disabled', ?, ?)
    ON CONFLICT(organization_id, locale) DO UPDATE SET label = excluded.label, updated_at = excluded.updated_at
  `, [`locale::${input.organizationId}::${locale}`, input.organizationId, locale, catalog.label, now, now])
  return await loadLanguage(db, input.organizationId, locale)
}

/** Publishing exposes authored translations; absent representations stay absent. */
export async function publishOrganizationLanguage(
  db: DbClient, _env: CloudflareEnv,
  input: { organizationId: string; locale: unknown },
) {
  const language = await assertOrganizationLanguage(db, input.organizationId, canonicalizeLocale(input.locale))
  const { locale } = language
  if (language.source) return loadLanguage(db, input.organizationId, locale)

  if (!await getPublishedTenantPage(db, input.organizationId, '/', locale)) {
    localizationError(409, 'LOCALIZATION_VALIDATION_FAILED', 'Translate the homepage before publishing this language', { missing: ['homepage'] })
  }

  const organization = await queryFirst<{ vertical: string; theme_id: string; navigation_json: string | null; values_json: string | null }>(db, `
    SELECT o.vertical, o.theme_id, json_extract(o.settings_json, '$.config.navigation') AS navigation_json, rl.values_json
      FROM organization o
      LEFT JOIN ${RESOURCE_LOCALIZATIONS_SQL} rl ON rl.organization_id = o.id AND rl.resource_type = 'organization'
        AND rl.resource_id = o.id AND rl.locale = ?
     WHERE o.id = ?
  `, [locale, input.organizationId])
  if (!organization) localizationError(404, 'LOCALIZATION_NOT_FOUND', 'Organization was not found', { organization_id: input.organizationId })
  const legalPractice = isLegalPracticeSite({ vertical: organization.vertical, themeId: organization.theme_id })
  if (legalPractice || organization.navigation_json !== null || organization.values_json !== null) {
    validateLocalizedValues('organization', organization.values_json === null ? {} : JSON.parse(organization.values_json), undefined, {
      publishedLegalPractice: legalPractice,
      navigation: organization.navigation_json === null ? null : parseSiteNavigation(JSON.parse(organization.navigation_json)),
    })
  }

  const now = new Date().toISOString()
  const [published] = await executeBatch(db, [{ query: `
    UPDATE organization_locales SET status = 'published',
      activated_at = COALESCE(activated_at, ?), disabled_at = NULL, updated_at = ?
     WHERE organization_id = ?  AND locale = ? AND is_source = 0
       AND (SELECT json_extract(settings_json, '$.config.navigation') FROM organization WHERE id = ?) IS ?
       AND (SELECT metadata_json FROM content_documents WHERE organization_id = ? AND resource_type = 'organization'
         AND resource_id = ? AND locale = ? AND kind = 'resource' AND row_role = 'representation') IS ?
  `, params: [now, now, input.organizationId, locale, input.organizationId, organization.navigation_json,
    input.organizationId, input.organizationId, locale, organization.values_json] },
  publicResourceCacheInvalidationQuery(input.organizationId, 'language-published', { query: 'changes() = 1', params: [] })])
  if (published!.meta.changes !== 1) localizationError(409, 'LOCALIZATION_VALIDATION_FAILED', 'The navigation or its translation changed. Read it again before publishing the language.')
  return await loadLanguage(db, input.organizationId, locale)
}

export async function disableOrganizationLanguage(
  db: DbClient,
  input: { organizationId: string; locale: unknown },
) {
  const locale = canonicalizeLocale(input.locale)
  if (locale === (await getPersistedSourceLocale(db, input.organizationId)).locale) localizationError(422, 'LOCALIZATION_VALIDATION_FAILED', 'The source language cannot be disabled')
  const language = await loadLanguage(db, input.organizationId, locale)
  if (!language) localizationError(404, 'LOCALIZATION_NOT_FOUND', 'Language not found', { locale })
  const now = new Date().toISOString()
  await executeBatch(db, [{ query: `UPDATE organization_locales SET status = 'disabled', disabled_at = COALESCE(disabled_at, ?), updated_at = ?
    WHERE organization_id = ?  AND locale = ? AND is_source = 0`, params: [now, now, input.organizationId, locale] },
  publicResourceCacheInvalidationQuery(input.organizationId, 'language-disabled', { query: 'changes() = 1', params: [] })])
  return await loadLanguage(db, input.organizationId, locale)
}

export async function deleteDisabledOrganizationLanguageContent(
  db: DbClient,
  input: { organizationId: string; locale: unknown },
): Promise<{ deleted: true; locale: string }> {
  const locale = canonicalizeLocale(input.locale)
  if (locale === (await getPersistedSourceLocale(db, input.organizationId)).locale) localizationError(422, 'LOCALIZATION_VALIDATION_FAILED', 'Source content cannot be deleted')
  const language = await loadLanguage(db, input.organizationId, locale)
  if (language && language.status !== 'disabled') localizationError(409, 'LOCALIZATION_VALIDATION_FAILED', 'Disable the language before permanently deleting its content', { locale })
  const documents = await queryAll<{ id: string }>(db, `SELECT id FROM content_documents
    WHERE organization_id = ?  AND locale = ? AND row_role = 'representation'`, [input.organizationId, locale])
  const statements = [
    { query: `UPDATE organization_locales SET locale = NULL WHERE organization_id = ? AND locale = ? AND status <> 'disabled'`, params: [input.organizationId, locale] },
    { query: `DELETE FROM organization_redirects WHERE organization_id = ? AND locale = ?`, params: [input.organizationId, locale] },
    ...documents.flatMap(document => prepareContentDocumentDeletion({ documentId: document.id, organizationId: input.organizationId})),
    { query: `DELETE FROM organization_locales WHERE organization_id = ? AND locale = ? AND is_source = 0 AND status = 'disabled'`, params: [input.organizationId, locale] },
    // Its redirects leave the public site even when it has no documents.
    ...documents.length ? [] : [publicResourceCacheInvalidationQuery(input.organizationId, 'language-deleted')],
  ]
  await executeBatch(db, statements, { operation: 'delete disabled language content' })
  return { deleted: true, locale }
}


export function prepareOrganizationLanguageSettings(organizationId: string | { sql: string }, includeProgress = false) {
  const languageQuery: BatchQuery = { query: `SELECT id, organization_id, locale, label, is_source, status FROM organization_locales
    WHERE organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql}`, params: typeof organizationId === 'string' ? [organizationId] : [] }
  const progress = includeProgress ? prepareOrganizationLocalizationProgress(organizationId) : null
  return { queries: [languageQuery, ...(progress?.queries ?? [])], read([languagesResult, ...rows]: D1Result[], resolvedId: string, slug: string) {
    const languageRows = languagesResult!.results as { locale: string; is_source: number; status: 'published' | 'disabled' }[]
    const source = sourceLocaleFromRows(resolvedId, languageRows.filter(language => language.is_source === 1))
    const languages = languageRows.map(language => {
      const catalog = platformLocale(language.locale)
      if (!catalog) localizationError(500, 'PLATFORM_LOCALE_UNAVAILABLE', 'The saved organization language has no platform catalog', { locale: language.locale })
      return { locale: language.locale, is_source: language.is_source, status: language.status, label: catalog.label }
    })
    const availableCatalogs = PLATFORM_LOCALES.filter(catalog => catalog.locale !== source.locale)
      .map(({ locale, label, direction }) => ({ locale, label, direction }))
    return { languages, available_catalogs: availableCatalogs,
      ...(progress ? { progress: progress.read(rows, slug, languages.filter(language => !language.is_source).map(language => language.locale)) } : {}) }
  } }
}
