import { HTTPError, type H3Event } from 'nitro'
import { executeBatch, queryFirst, type DbClient } from '~/server/db'
import { resolveOrganizationFontPreset, type OrganizationFontPreset } from '~/shared/organization-fonts'
import { parseSitePalette, type SitePalette } from '~/shared/site-palette'
import { parseSiteRecipe, SITE_RECIPE_KEYS, type SiteRecipe } from '~/shared/site-recipe'
import { publicTenantVisibilitySql } from '~/server/utils/public-base'
import { cloudflareEnv } from '~/server/utils/api-response'
import { assertExactCanonicalLocale, publicTenantLocaleNames, readPublicSourceLocale } from '~/server/utils/localization'
import { platformLocale } from '~/shared/platform-locales'
import { indexStoredPublicLocalizations, preloadedPublicLocalizations, publicLocalizationsQuery, type StoredPublicLocalizationRow } from '~/server/utils/public-localization'
import { isRecord } from '~/server/utils/type-guards'

export interface OrganizationConfig extends SiteRecipe {
  palette?: SitePalette
  font_preset?: OrganizationFontPreset
  press_email?: string
  partnerships_email?: string
  catering_email?: string
  careers_email?: string
  /**
   * Read-only here. It is the Google Analytics integration's measurement id,
   * and choosing a GA4 property is the one thing that writes it.
   */
  google_analytics_measurement_id?: string
}


export const CONFIG_COLUMNS = `
  json_extract(o.settings_json, '$.config.palette') AS palette,
  json_extract(o.settings_json, '$.config.font_preset') AS font_preset,
  json_type(o.settings_json, '$.config.font_preset') AS font_preset_type,
${SITE_RECIPE_KEYS.map(key => `  json_extract(o.settings_json, '$.config.${key}') AS ${key},`).join('\n')}
  json_extract(o.settings_json, '$.config.press_email') AS press_email,
  json_extract(o.settings_json, '$.config.partnerships_email') AS partnerships_email,
  json_extract(o.settings_json, '$.config.catering_email') AS catering_email,
  json_extract(o.settings_json, '$.config.careers_email') AS careers_email,
  (SELECT i.measurement_id FROM organization_integrations i WHERE i.organization_id = o.id AND i.provider = 'google_analytics') AS google_analytics_measurement_id`

export type ConfigRow = Record<keyof OrganizationConfig | 'font_preset_type', unknown>

export const getConfig = async (db: DbClient, organizationId: string): Promise<OrganizationConfig> => {
  const row = await queryFirst<ConfigRow>(db, `SELECT ${CONFIG_COLUMNS} FROM organization o WHERE o.id = ?`, [organizationId])
  if (!row) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
  return parseConfig(row)
}

export function parseConfig(row: ConfigRow): OrganizationConfig {
  const config: OrganizationConfig = {}
  for (const key of ["press_email","partnerships_email","catering_email","careers_email","google_analytics_measurement_id"] as const) {
    const value = row[key]
    if (value == null) continue
    if (typeof value !== 'string') throw new Error('Invalid stored site setting: ' + key)
    config[key] = value
  }
  Object.assign(config, parseSiteRecipe(row))
  // A missing optional setting is the Default. An explicit null or an
  // unsupported stored value is not a valid preset.
  config.font_preset = resolveOrganizationFontPreset(row.font_preset_type === null ? undefined : row.font_preset)
  if (row.palette != null) config.palette = parseSitePalette(JSON.parse(String(row.palette)))
  return config
}

export const PUBLIC_CONFIG_COLUMNS = `${CONFIG_COLUMNS},
  json_extract(o.settings_json, '$.config.announcement') AS announcement_json,
  (SELECT ma.public_url FROM media_placements mp
    JOIN media_assets ma ON ma.id = mp.asset_id AND ma.status = 'active'
    WHERE mp.organization_id = o.id AND mp.owner_type = 'organization' AND mp.owner_id = o.id
      AND mp.slot = 'announcement' AND mp.sort_order = 0 AND mp.status = 'active' LIMIT 1) AS announcement_public_url`

export type PublicConfigRow = ConfigRow & {
  default_currency: string | null
  announcement_json: string | null
  announcement_public_url: string | null
}

/** Canonical public site settings and announcement, shared by API and SSR. */
export async function getPublicConfig(event: H3Event, organizationId: string, requestedLocale?: string) {
  if (organizationId !== event.context.organizationId) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
  const db = cloudflareEnv(event).db
  if (!db) throw new HTTPError({ statusCode: 503, statusMessage: 'Database unavailable' })
  const source = await readPublicSourceLocale(event, db, organizationId)
  const locale = assertExactCanonicalLocale(requestedLocale ?? source.locale)
  if (!platformLocale(locale)) throw new HTTPError({ statusCode: 404, statusMessage: 'Application language was not found' })
  const secondary = locale !== source.locale
  const publishedLocales = publicTenantLocaleNames(event, organizationId)
  let published = !secondary || (publishedLocales ? publishedLocales.includes(locale) : null)
  const preloaded = event.context.tenantConfigRow as (PublicConfigRow & { id: string }) | undefined
  let organization: PublicConfigRow | null = preloaded?.id === organizationId ? preloaded : null
  let localizations = secondary ? preloadedPublicLocalizations(event, organizationId, locale) : []
  const queries = [
    ...organization ? [] : [{ query: `SELECT ${PUBLIC_CONFIG_COLUMNS}, o.default_currency FROM organization o
      WHERE o.id = ? AND ${publicTenantVisibilitySql('o', event.context.previewAuthorized === true)} LIMIT 1`, params: [organizationId] }],
    ...published === null ? [{ query: "SELECT status FROM organization_locales WHERE organization_id = ? AND locale = ?", params: [organizationId, locale] }] : [],
    ...localizations ? [] : [publicLocalizationsQuery(organizationId, locale, ['organization', 'business_location'])],
  ]
  if (queries.length) {
    const rows = await executeBatch(db, queries, { operation: 'Read localized public configuration' })
    let index = 0
    if (!organization) organization = rows[index++]?.results[0] as PublicConfigRow | undefined ?? null
    if (published === null) published = (rows[index++]?.results[0] as { status: string } | undefined)?.status === 'published'
    if (!localizations) localizations = rows[index]!.results as StoredPublicLocalizationRow[]
  }
  if (!organization) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
  const words = secondary
    ? published ? indexStoredPublicLocalizations(localizations ?? []).find(item => item.resourceType === 'organization' && item.resourceId === organizationId)?.values.announcement ?? {} : {}
    : undefined
  return publicConfigFromRow(organization, isRecord(words) ? words : undefined)
}

export function publicConfigFromRow(organization: PublicConfigRow, words?: Record<string, unknown>) {
  const parsedAnnouncement = organization.announcement_json ? JSON.parse(organization.announcement_json) : null
  const translated = (field: 'headline' | 'description' | 'cta_label') => words === undefined
    ? parsedAnnouncement[field] ?? null : typeof words[field] === 'string' ? words[field] : null
  const announcement = parsedAnnouncement?.enabled === true && parsedAnnouncement.headline?.trim() && translated('headline')?.trim()
    ? {
        headline: translated('headline'),
        description: translated('description'),
        cta_label: translated('cta_label'),
        cta_url: parsedAnnouncement.cta_url ?? null,
        dismissible: parsedAnnouncement.dismissible ?? true,
        format: parsedAnnouncement.format === 'banner' ? 'banner' : 'modal',
        image_url: organization.announcement_public_url,
      }
    : null

  const config = { ...parseConfig(organization), default_currency: organization.default_currency }
  return { success: true, config, announcement }
}
