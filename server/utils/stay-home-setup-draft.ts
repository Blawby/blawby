import { HTTPError } from 'nitro'
import { execute, executeBatch, type DbClient } from '~/server/db'
import { hydrateMediaAssetRefs, mediaAssetRefsQuery, resolveMediaAssetRefs, type MediaAsset } from '~/server/utils/media-asset-manager'
import { creationDedupeKey, creationRequestHash } from '~/server/utils/organization-events'
import type { ViewerTerms } from '~/server/utils/member-access'
import { organizationFeaturesFromRow, organizationFeaturesQuery } from '~/server/utils/cms-capabilities'
import { parsePostalAddress } from '~/utils/postal-address'
import { ADDRESS_LABELS } from '~/server/utils/address-fields'
import { isCurrencyCode } from '~/shared/currencies'
import { stayHomeDraftInput, STAY_SETUP_DESCRIPTION_LIMIT, STAY_SETUP_MIN_PHOTOS, STAY_SETUP_TITLE_LIMIT, STAY_WEEKEND_ADJUSTMENT_MIN, STAY_WEEKEND_ADJUSTMENT_MAX, type StayHomeDraftInput, type StayHomeSetupResponse } from '~/shared/stay-home-setup'
import { stayAmenities, stayAmenityGroups, stayListingTypes, stayPropertyTypeGroups, stayPropertyTypes } from '~/shared/stay-listing'
import { MAX_ORDERED_MEDIA_ASSETS } from '~/shared/media-placement-contract'
import { MAX_STAY_NIGHTS, type StayPricingRule } from '~/shared/bookings'
import { staySafetyFields, STAY_SAFETY_DETAILS_LIMIT } from '~/shared/stay-safety'
import { platformText } from '~/shared/platform-locales'
import { currencySymbol } from '~/server/utils/offering-setup'
import { lodgingBookingChoices, stayConfirmationMode } from '~/shared/lodging-booking'

export const propertyGroups = Object.entries(stayPropertyTypeGroups())

export const highlightChoices = [
  { value: 'peaceful', icon: 'i-lucide-leaf' },
  { value: 'unique', icon: 'i-lucide-sparkles' },
  { value: 'family_friendly', icon: 'i-lucide-users' },
  { value: 'stylish', icon: 'i-lucide-armchair' },
  { value: 'central', icon: 'i-lucide-map-pin' },
  { value: 'spacious', icon: 'i-lucide-expand' },
]
export const disclosures = (['exterior_security_cameras', 'noise_decibel_monitors', 'weapons_on_property'] as const).map(key => ({
  key, label: staySafetyFields()[key].name, required: false, detail_key: staySafetyFields()[key].detailsKey,
}))
/** Airbnb's own setup discounts, as the pricing rules a new home starts with. */
export const SETUP_DISCOUNTS = {
  last_minute_percent: { label: 'discount_last_minute', rule_type: 'BOOKED_WITHIN_AT_MOST_X_DAYS', threshold_one: 14 },
  weekly_percent: { label: 'stay_setup_weekly_discount', rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 7 },
  monthly_percent: { label: 'stay_setup_monthly_discount', rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 28 },
} as const satisfies Record<string, Omit<StayPricingRule, 'price_change'> & { label: string }>
export const suggestedDiscounts = { last_minute_percent: 7, weekly_percent: 10, monthly_percent: 20 } satisfies Record<keyof typeof SETUP_DISCOUNTS, number>
export function stayHomeSetupSteps(locale = 'en') {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const propertyChoices = Object.entries(stayPropertyTypes(locale)).map(([value, { label, icon }]) => ({
    value, label: value === 'house' ? stayPropertyTypeGroups(locale).houses.label : value === 'apartment' ? stayPropertyTypeGroups(locale).apartments.label : label, icon,
  }))
  const prominentTypes = ['house', 'apartment']
  const typesByName = propertyChoices.filter(choice => !prominentTypes.includes(choice.value)).sort((a, b) => a.label.localeCompare(b.label, locale))
  const priceFields = [
    { key: 'base_price', label: t('stay_setup_base_price'), required: true },
    { key: 'weekend_adjustment', label: t('stay_setup_weekend_adjustment'), detail: t('friday_and_saturday_nights'), required: false },
  ]
  const weekendCount = { key: 'weekend_adjustment', label: t('stay_setup_weekend_adjustment'), min: STAY_WEEKEND_ADJUSTMENT_MIN, max: STAY_WEEKEND_ADJUSTMENT_MAX, step: 1 }
  return [
    { id: 'address-search', title: t('stay_setup_address_search'), action: t('next'), search_placeholder: t('stay_setup_address_search'), manual_label: t('stay_setup_address_manual') },
    { id: 'address', title: t('stay_setup_address'), action: t('next'), fields: [
      { key: 'country', label: t(ADDRESS_LABELS.country), required: true },
      { key: 'address', label: t(ADDRESS_LABELS.street_address), required: true },
      { key: 'city', label: t(ADDRESS_LABELS.city), required: true },
      { key: 'state', label: t(ADDRESS_LABELS.region), required: false },
      { key: 'zip_code', label: t(ADDRESS_LABELS.postal_code), required: false },
      { key: 'timezone', label: t('time_zone'), required: true },
    ] },
    { id: 'property', title: t('stay_setup_property'), action: t('next'),
      choices: [...prominentTypes.map(type => propertyChoices.find(choice => choice.value === type)!), ...typesByName] },
    { id: 'access', title: t('stay_setup_access'), action: t('next'), choices: Object.entries(stayListingTypes(locale)).map(([value, type]) => ({
      value, label: value === 'private_room' ? t('stay_setup_private_room') : type.label, detail: type.description,
      icon: value === 'entire_place' ? 'i-lucide-house' : value === 'private_room' ? 'i-lucide-door-closed' : 'i-lucide-bed-double',
    })) },
    { id: 'pin', title: t('stay_setup_pin'), action: t('next') },
    { id: 'visibility', title: t('stay_setup_visibility'), action: t('next') },
    { id: 'rooms', title: t('stay_setup_rooms'), detail: t('stay_setup_rooms_detail'), action: t('next'), counts: [
      { key: 'max_guests', label: t('guests'), min: 1, max: 99, step: 1 },
      { key: 'bedrooms', label: t('bedrooms'), min: 0, max: 50, step: 1 },
      { key: 'beds', label: t('beds'), min: 0, max: Number.MAX_SAFE_INTEGER, step: 1 },
      { key: 'bathrooms', label: t('bathrooms'), min: 0, max: 50, step: 0.5 },
    ] },
    { id: 'amenities', title: t('stay_setup_amenities'), action: t('next'),
      groups: Object.values(stayAmenityGroups(locale)).map(group => ({
        label: group.label, choices: group.amenities.map(value => ({ value, label: stayAmenities(locale)[value].label, icon: stayAmenities(locale)[value].icon, symbol: stayAmenities(locale)[value].symbol })),
      })) },
    { id: 'photos', title: t('stay_setup_photos'), detail: t('stay_setup_photos_detail', { count: STAY_SETUP_MIN_PHOTOS }), action: t('next'), min_photos: STAY_SETUP_MIN_PHOTOS, max_photos: MAX_ORDERED_MEDIA_ASSETS },
    { id: 'title', title: t('stay_setup_title'), detail: t('stay_setup_title_detail'), action: t('next'), name_label: t('listing_title'), max_length: STAY_SETUP_TITLE_LIMIT },
    { id: 'highlights', title: t('stay_setup_highlights'), detail: t('stay_setup_highlights_detail'), action: t('next'),
      choices: highlightChoices.map(({ value, icon }) => ({ value, label: t(`stay_setup_highlight_${value}`), icon })), max_selections: 2 },
    { id: 'description', title: t('stay_setup_description'), detail: t('stay_setup_description_detail'), action: t('next'), name_label: t('listing_description'), max_length: STAY_SETUP_DESCRIPTION_LIMIT },
    // How guests book is chosen beside the minimum stay, as Airbnb's booking settings: approving each request, or Instant Book.
    { id: 'booking', title: t('minimum_nights'), detail: t('stay_setup_booking_detail'), action: t('next'),
      counts: [{ key: 'min_nights', label: t('minimum_nights'), min: 1, max: MAX_STAY_NIGHTS, step: 1 }],
      choices: lodgingBookingChoices(locale).map(({ value, label, description, icon }) => ({ value, label, icon, detail: description })) },
    { id: 'pricing', title: t('stay_setup_pricing'), detail: t('stay_setup_pricing_detail'), action: t('next'), fields: priceFields, counts: [weekendCount] },
    { id: 'discounts', title: t('stay_setup_discounts'), detail: t('stay_setup_discounts_detail'), action: t('next'),
      choices: Object.entries(SETUP_DISCOUNTS).map(([value, { label, threshold_one }]) => ({ value, label: t(label), detail: t(value === 'last_minute_percent' ? 'stay_setup_discount_days' : 'stay_setup_discount_nights', { value_1: threshold_one }), icon: 'i-lucide-percent', suggested_percent: suggestedDiscounts[value as keyof typeof suggestedDiscounts] })),
      counts: Object.keys(SETUP_DISCOUNTS).map(key => ({ key, label: '%', min: 1, max: 99, step: 1 })) },
    { id: 'disclosures', title: t('stay_setup_disclosures'), detail: t('stay_setup_disclosures_detail'), action: t('finish'),
      fields: disclosures.map(item => ({ ...item, label: staySafetyFields(locale)[item.key].name })), max_length: STAY_SAFETY_DETAILS_LIMIT },
  ] satisfies (Exclude<Extract<StayHomeSetupResponse, { steps: unknown }>['steps'][number], { id: 'pricing' }> | { id: 'pricing'; title: string; action: string; detail?: string; fields: typeof priceFields; counts: typeof weekendCount[] })[] // Currency is resolved per workspace.
}

type Scope = { id: string; memberId: string }
type Draft = StayHomeDraftInput & { revision: string; finishHash?: string }

export const stayHomeDraftChanged = () => new HTTPError({ statusCode: 409, message: 'Your home setup changed. Reopen it to continue.', data: { code: 'STAY_HOME_DRAFT_CHANGED' } })

export async function readStayHomeSetupDraft(db: DbClient, organization: Scope) {
  const plan = prepareStayHomeSetupDraft(organization.id, organization.memberId)
  return plan.read((await executeBatch(db, [plan.query], { operation: 'Read home setup draft' }))[0]!)
}

export function prepareStayHomeSetupDraft(organization: string | { sql: string }, member: string | { sql: string }) {
  return { query: { query: `SELECT payload_json, revision FROM stay_home_setup_drafts WHERE organization_id = ${typeof organization === 'string' ? '?' : organization.sql} AND member_id = ${typeof member === 'string' ? '?' : member.sql}`,
    params: [...typeof organization === 'string' ? [organization] : [], ...typeof member === 'string' ? [member] : []] },
    read(result: D1Result) { return readSetupDraft(result.results[0] as { payload_json: string; revision: string } | undefined) },
  }
}

function readSetupDraft(row: { payload_json: string; revision: string } | null | undefined) {
  if (!row) return null
  const payload = JSON.parse(row.payload_json)
  return { ...stayHomeDraftInput.parse(payload), revision: row.revision, finishHash: typeof payload.finishHash === 'string' ? payload.finishHash : undefined }
}

export type StayHomeSetupLocation = { id: string; address: string | null; timezone: string | null; latitude: number | null; longitude: number | null; stay_map_sharing: 'general' | 'specific' }

// The onboarding location is the address the owner has already supplied for their first home.
export function stayHomeSetupAddressDefaults(main: StayHomeSetupLocation | null | undefined) {
  const postal = parsePostalAddress(main?.address)
  const unit = postal?.addressLines.slice(1).join(', ')
  return {
    address: postal?.addressLines[0] ?? '',
    ...(unit ? { address_line_2: unit } : {}), ...(postal?.sublocality ? { sublocality: postal.sublocality } : {}),
    city: postal?.locality ?? '',
    state: postal?.administrativeArea ?? '',
    country: postal?.regionCode ?? '',
    zip_code: postal?.postalCode ?? '',
    timezone: main?.timezone ?? '',
  }
}

/** A home's street and unit as one text, which is how the released apps ask for them. */
export const stayHomeStreet = (address: { address: string; address_line_2?: string | null }) => [address.address, address.address_line_2].filter(Boolean).join(', ')

export function stayHomeSetupWorkspaceQuery(organization: string, params: unknown[] = []) {
  return { query: `SELECT o.timezone, o.default_currency,
    CASE WHEN NOT EXISTS (SELECT 1 FROM product_stay_configs WHERE organization_id = o.id) THEN (
      SELECT json_extract(d.payload_json, '$.source.details.confirmation_mode')
      FROM onboarding_drafts d WHERE d.organization_id = o.id AND d.status IN ('active', 'committed')
      ORDER BY d.updated_at DESC, d.id DESC LIMIT 1
    ) END AS confirmation_mode
    FROM organization o WHERE o.id = ${organization}`, params }
}

export function prepareStayHomeSetup(viewer: ViewerTerms, locale = 'en') {
  const org = { sql: viewer.organization }
  const draft = `SELECT payload_json, revision FROM stay_home_setup_drafts WHERE organization_id = ${viewer.organization} AND member_id = ${viewer.member}`
  const photos = mediaAssetRefsQuery(org, { sql: `SELECT value FROM json_each((SELECT payload_json FROM (${draft})), '$.photo_ids')` })
  return {
    queries: [
      organizationFeaturesQuery(org),
      stayHomeSetupWorkspaceQuery(viewer.organization),
      { query: `SELECT id, address, timezone, latitude, longitude, stay_map_sharing FROM business_locations
        WHERE organization_id = ${viewer.organization} AND slug = 'main' AND status = 'active'
          AND NOT EXISTS (SELECT 1 FROM product_stay_configs WHERE organization_id = ${viewer.organization})`, params: [] },
      { query: draft, params: [] }, photos,
    ],
    read([features, workspaceRows, mainRows, draftRows, photoRows]: D1Result[]): { flow: Extract<StayHomeSetupResponse, { steps: unknown }>; address: ReturnType<typeof stayHomeSetupAddressDefaults> } {
      if (!organizationFeaturesFromRow(features!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0]).includes('stays')) throw new HTTPError({ statusCode: 422, message: 'This business has no places to stay', data: { code: 'STAYS_REQUIRED' } })
      const workspace = workspaceRows!.results[0] as { timezone: string | null; default_currency: string; confirmation_mode: unknown } | undefined
      if (!isCurrencyCode(workspace?.default_currency)) throw new Error('Workspace is missing its pricing currency')
      const currency = workspace.default_currency
      const main = mainRows!.results[0] as StayHomeSetupLocation | undefined
      const current = readSetupDraft(draftRows!.results[0] as Parameters<typeof readSetupDraft>[0])
      let draft: Extract<StayHomeSetupResponse, { steps: unknown }>['draft'] = null
      if (current) {
        const { photo_ids, finishHash, ...saved } = current
        draft = { ...saved, photos: resolveMediaAssetRefs(photoRows!.results as MediaAsset[], { refs: photo_ids.map(asset_id => ({ asset_id })), allowedKinds: ['image'], fieldName: 'photos' }).map(({ asset_id, public_url }) => ({ asset_id, public_url })), ...(finishHash ? { finishing: true } : {}) }
      }
      const address = stayHomeSetupAddressDefaults(main)
      const { address_line_2: _unit, sublocality: _neighbourhood, ...parts } = address
      return { address, flow: {
        steps: stayHomeSetupSteps(locale).map(step => step.id === 'pricing' ? { ...step, currency, currency_symbol: currencySymbol(currency) } : step),
        defaults: { ...parts, address: stayHomeStreet(address),
          ...(main ? { location_id: main.id } : {}), ...(main?.latitude != null && main.longitude != null ? { latitude: main.latitude, longitude: main.longitude } : {}), stay_map_sharing: main?.stay_map_sharing ?? 'general', timezone: main?.timezone || workspace.timezone || '', min_nights: 1,
          confirmation_mode: stayConfirmationMode(workspace.confirmation_mode ?? 'instant'), max_guests: 1, bedrooms: 0, beds: 0, bathrooms: 0 },
        exit_label: platformText(locale, 'cms.save_and_exit'), back_label: platformText(locale, 'cms.back'), draft,
      } }
    },
  }
}

export async function stayHomeDraftPhotos(db: DbClient, organizationId: string, ids: string[]) {
  const assets = await hydrateMediaAssetRefs(db, { organizationId, refs: ids.map(asset_id => ({ asset_id })), allowedKinds: ['image'], fieldName: 'photos' })
  return assets.map(({ asset_id, public_url }) => ({ asset_id, public_url }))
}

export async function writeStayHomeSetupDraft(db: DbClient, organization: Scope, input: StayHomeDraftInput, current: Draft | null, finish = false) {
  const finishHash = finish ? await creationRequestHash({ ...input, amenities: [...input.amenities].sort() }) : undefined
  if (current?.finishHash) {
    if (finishHash === current.finishHash) return current.revision
    throw stayHomeDraftChanged()
  }
  const revision = finish && current ? current.revision : crypto.randomUUID()
  const payload = JSON.stringify({ ...input, finishHash })
  const result = current
    ? await execute(db, `UPDATE stay_home_setup_drafts SET payload_json = ?, revision = ?
        WHERE organization_id = ? AND member_id = ? AND revision = ? AND json_type(payload_json, '$.finishHash') IS NULL`,
      [payload, revision, organization.id, organization.memberId, current.revision])
    : await execute(db, `INSERT INTO stay_home_setup_drafts (payload_json, revision, organization_id, member_id) VALUES (?, ?, ?, ?)
        ON CONFLICT(organization_id, member_id) DO NOTHING`, [payload, revision, organization.id, organization.memberId])
  if (result.meta.changes !== 1) throw stayHomeDraftChanged()
  return revision
}

export async function clearStayHomeSetupDraft(db: DbClient, organization: Scope, revision: string) {
  await execute(db, 'DELETE FROM stay_home_setup_drafts WHERE organization_id = ? AND member_id = ? AND revision = ?', [organization.id, organization.memberId, revision])
}

/**
 * Removes an unfinished home. Before Finish its setup writes one row, this draft (its photos are the workspace's library uploads), so the delete
 * is that row. A draft that is finishing is refused: its home is being created.
 */
/** Removes the reader's unfinished home. One that has begun finishing is being created and stays; one already gone says so. */
export async function removeStayHomeSetupDraft(db: DbClient, organization: Scope, locale: string) {
  const result = await execute(db, `DELETE FROM stay_home_setup_drafts WHERE organization_id = ? AND member_id = ? AND json_type(payload_json, '$.finishHash') IS NULL`,
    [organization.id, organization.memberId])
  if (result.meta.changes === 1) return
  const finishing = await readStayHomeSetupDraft(db, organization)
  throw new HTTPError({ statusCode: 409, message: platformText(locale, finishing ? 'cms.listing_being_created_cannot_remove' : 'cms.no_unfinished_listing_to_remove'),
    data: { code: finishing ? 'STAY_HOME_DRAFT_FINISHING' : 'STAY_HOME_DRAFT_GONE' } })
}

/** Remove listing, asked first: the one operation that removes an unfinished home, from its Continue card and from inside its setup. */
export function removeUnfinishedListing(locale: string, slug: string, returnTo?: string) {
  const t = (key: string) => platformText(locale, `cms.${key}`)
  return { kind: 'request' as const, label: t('remove_listing'), requests: [{ path: `/api/dashboard/stay-homes/setup?${new URLSearchParams({ org: slug })}`, method: 'DELETE' as const }],
    confirm: { title: t('remove_this_listing'), detail: t('remove_unfinished_listing_detail'), confirm_label: t('remove_listing'), cancel_label: t('cancel') },
    ...(returnTo ? { return_to: returnTo } : {}) }
}

export async function reopenUncommittedStayHomeSetupDraft(db: DbClient, organization: Scope, revision: string, idempotencyKey: string) {
  await execute(db, `UPDATE stay_home_setup_drafts SET payload_json = json_remove(payload_json, '$.finishHash')
    WHERE organization_id = ? AND member_id = ? AND revision = ?
      AND NOT EXISTS (SELECT 1 FROM activity_entries WHERE dedupe_key IN (?, ?))`, [organization.id, organization.memberId, revision,
    creationDedupeKey('location', organization.id, idempotencyKey), creationDedupeKey('product', organization.id, idempotencyKey)])
}
