import { HTTPError, type H3Event } from 'nitro'
import { z } from 'zod'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { validatedInternalPath } from '~/shared/auth/return-target'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { currencyChoices } from '~/shared/currencies'
import { lodgingBookingChoices } from '~/shared/lodging-booking'
import { ONBOARDING_STEP_IDS, WEBSITE_ONBOARDING_EXIT_PATH, onboardingSubdomainCandidate, type OnboardingStepId } from '~/shared/onboarding-flow'
import { PLATFORM_LOCALES, platformText } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'
import { TIMEZONE_OPTIONS, isValidTimezone, timezoneLabel } from '~/utils/timezone'
import { getPhoneCountry, listPhoneCountries } from '~/utils/phone'
import { ALL_VERTICALS, type OrganizationVertical } from '~/utils/vertical-copy'
import { executeBatch } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { activateOnboardingDraftAndRoute } from '~/server/utils/onboarding-activation'
import { saveOnboardingDraft } from '~/server/utils/onboarding-apply'
import { onboardingAnswers, onboardingFlow, readOnboardingFlow, type OnboardingFlow } from '~/server/utils/onboarding-flow'
import { freeSystemSubdomain } from '~/server/utils/domains'
import { autocompletePlaces, getPlaceDetails } from '~/server/utils/google-places'
import { HOUR_MS, incrementHourlyRateLimit } from '~/server/utils/hourly-rate-limit'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'
import { parseStoredOnboardingDraftPayload, prepareActiveOnboardingDraft, type StoredOnboardingDraftPayload } from '~/server/utils/onboarding-drafts'
import { deleteAbandonedDraftTenant } from '~/server/utils/tenant-deletion'

type ActiveDraft = NonNullable<ReturnType<ReturnType<typeof prepareActiveOnboardingDraft>['read']>>
type Answers = z.infer<typeof onboardingAnswers>

const STEP_TITLES: Record<OnboardingStepId, string> = {
  type: 'what_kind_of_business_do_you_run', business: 'what_s_your_business_called', location: 'where_is_your_business_based', timezone: 'what_time_zone_do_you_use',
  language: 'what_language_is_your_website_in', currency: 'what_currency_do_you_price_in', booking: 'pick_your_booking_settings',
}

/** A website on Blawby: a business's own, by its name, or a neutral one in the catalog's words. */
type Example = { image: string } & ({ name: string } | { text: string })

/** Each business type, and the website on Blawby it stands for, drawn above the choices as Vue's setup did. */
const BUSINESS_TYPES: Record<OrganizationVertical, { label: string; description?: string; icon: string; example: Example }> = {
  restaurant: { label: 'restaurant_cafe_or_bar', icon: 'i-lucide-utensils', example: { name: 'Kikuzuki', image: '/images/products/kikuzuki.png' } },
  experience: { label: 'experience_or_activity', icon: 'i-lucide-ticket', example: { name: 'Pottery House Krabi', image: '/images/products/pottery-house-website.webp' } },
  service: { label: 'law_firm_or_legal_practice', icon: 'i-lucide-briefcase', example: { name: 'North Carolina Legal Services', image: '/images/products/ncls.jpg' } },
  lodging: { label: 'lodging_or_vacation_rentals', icon: 'i-lucide-house', example: { name: 'Saltleaf Stays', image: '/images/products/saltleaf-stays-website.webp' } },
  agency: { label: 'agency', description: 'agencies_studios_consultants_and_creators_a_website_blog_case_studies_and_video_with_a_contact_form', icon: 'i-lucide-pen-tool',
    example: { text: 'your_agency_website', image: '/images/website/onboarding-neutral.webp' } },
}
const NEUTRAL_EXAMPLE: Example = { text: 'your_business_website', image: '/images/website/onboarding-neutral.webp' }

const emptyAnswers = (): Answers => onboardingAnswers.parse({ vertical: null, source: null, placeId: null, name: '', sourceLocale: null, country: '', timezone: '', currency: null })

/** A dashboard path the owner came from, which Save & exit returns to. Onboarding and the native app shell are not places to return to. */
export function onboardingReturnTarget(value: unknown) {
  const target = validatedInternalPath(value)
  const pathname = target?.split(/[?#]/, 1)[0]
  if (!pathname?.startsWith('/dashboard/') || /^\/dashboard\/(?:onboarding|app)(?:\/|$)/i.test(pathname)) return undefined
  return target
}

/** The answers a saved draft holds, as the flow reads them. */
function draftAnswers(row: ActiveDraft, payload: StoredOnboardingDraftPayload): Answers {
  const organization = row.resolved_organization_id ? { subdomain: row.resolved_subdomain } : null
  return onboardingAnswers.parse({
    vertical: row.vertical, source: row.source_type, placeId: payload.source.placeId, name: row.name,
    subdomain: organization ? undefined : payload.partial && payload.preview ? payload.subdomain_answer ?? undefined : row.subdomain_candidate ?? undefined,
    savedSubdomain: organization?.subdomain ?? null, sourceLocale: payload.source.details.source_locale,
    country: payload.source.details.country ?? '', timezone: payload.source.details.timezone ?? '',
    pausedStep: payload.partial ? payload.paused_step : undefined,
    currency: payload.source.details.currency, confirmationMode: payload.source.details.confirmation_mode,
  })
}

/** A draft its owner abandoned is cleaned up with its pending site, on the released apps' active-draft read (deleted with them at cutover). */
export async function discardAbandonedOnboardingDraft(env: CloudflareEnv, row: ActiveDraft, userId: string) {
  if (!row.organization_id || !row.subdomain_candidate) throw new HTTPError({ statusCode: 409, statusMessage: 'Website draft cleanup has no recorded organization or address. Its native ownership must be verified.', data: { code: 'ONBOARDING_DRAFT_DISCARD_INCOMPLETE', draft_id: row.id } })
  const outcome = await deleteAbandonedDraftTenant(env, {
    draftId: row.id, updated_at: row.updated_at, organizationId: row.organization_id,
    subdomain: row.subdomain_candidate, userId,
  })
  if ('refused' in outcome) throw new HTTPError({
    statusCode: outcome.refused === 'not_owner' ? 403 : outcome.refused === 'delete_incomplete' ? 500 : 409,
    statusMessage: outcome.refused === 'organization_is_live' ? 'This site is already live. Delete it from its dashboard instead.' : 'Website draft cleanup is incomplete. Retry discarding this draft.',
    data: { code: 'ONBOARDING_DRAFT_DISCARD_INCOMPLETE', draft_id: row.id, organization_id: row.organization_id },
  })
}

const STEP_PATH = '/api/dashboard/onboarding/step'
const ADDRESS_PATH = '/api/dashboard/onboarding/address'
const key = (name: string) => `answers.${name}`

const STEP_FIELDS: Record<OnboardingStepId, string[]> = {
  type: ['vertical'], business: ['name', 'place_query'], location: ['country', 'street_address', 'address_line_2', 'city', 'region', 'postal_code'],
  timezone: ['timezone'], language: ['source_locale'], currency: ['currency'], booking: ['confirmation_mode'],
}

type StepField = 'name' | 'subdomain' | 'country' | 'streetAddress' | 'addressLine2' | 'city' | 'region' | 'postalCode' | 'timezone' | 'sourceLocale' | 'currency'
const FIELD_LABELS: Record<StepField, string> = {
  name: 'business_name', subdomain: 'website_address', country: 'country', streetAddress: 'street_address', addressLine2: 'unit_floor_or_neighborhood',
  city: 'city_or_town', region: 'province_or_region', postalCode: 'postal_code', timezone: 'time_zone', sourceLocale: 'website_language', currency: 'pricing_currency',
}

/** The same flow in the native apps' own setup screens, which draw each step from its field names and choices. */
export async function readNativeOnboardingFlow(env: CloudflareEnv, locale: string, answers: Answers, options: { validateSubdomain: boolean }) {
  const t = (name: string) => platformText(locale, `cms.${name}`)
  const flow = await readOnboardingFlow(env, answers, options)
  const named = (example: Example) => ({ name: 'name' in example ? example.name : t(example.text), image: example.image })
  const zone = answers.timezone || flow.proposedTimezone
  const asksAddress = !answers.savedSubdomain && (answers.subdomain !== undefined || flow.subdomainError !== undefined)
  const fields: Record<OnboardingStepId, StepField[]> = {
    type: [], business: ['name', ...asksAddress ? ['subdomain' as const] : []],
    location: ['country', 'streetAddress', 'addressLine2', 'city', 'region', 'postalCode', ...flow.proposedTimezone ? ['timezone' as const] : []],
    timezone: ['timezone'], language: ['sourceLocale'], currency: ['currency'], booking: [],
  }
  return {
    ...flow,
    subdomainError: flow.subdomainError && t(flow.subdomainError === 'taken' ? 'that_website_address_is_taken_choose_another' : 'start_and_end_with_a_letter_or_number'),
    steps: flow.steps.map(step => ({ ...step, title: t(STEP_TITLES[step.id]),
      nextLabel: t(step.action === 'commit' ? 'finish' : step.id === 'type' ? 'continue' : 'next'),
      fields: fields[step.id].map(field => ({ key: field, label: t(FIELD_LABELS[field]) })) })),
    exitLabel: t(answers.vertical ? 'save_and_exit' : 'exit'), backLabel: t('back'),
    neutralWebsiteExample: named(NEUTRAL_EXAMPLE),
    businessLookup: { importLabel: t('import_from_google_maps'), manualLabel: t('enter_details_manually'), searchPlaceholder: t('search_for_your_business') },
    countries: listPhoneCountries(), currencies: currencyChoices(),
    timezones: [...new Set([...isValidTimezone(zone) ? [zone] : [], ...TIMEZONE_OPTIONS])].map(value => ({ value, label: timezoneLabel(value) })),
    bookingChoices: answers.vertical === 'lodging' ? lodgingBookingChoices(locale) : [],
    languages: PLATFORM_LOCALES.map(({ locale: value, label }) => ({ value, label })),
    businessTypes: ALL_VERTICALS.map(value => ({ value, label: t(BUSINESS_TYPES[value].label), icon: BUSINESS_TYPES[value].icon, example: named(BUSINESS_TYPES[value].example),
      ...(BUSINESS_TYPES[value].description ? { description: t(BUSINESS_TYPES[value].description!) } : {}) })),
  }
}

/** The active draft's flow, or a new setup's, on its first native read. */
export function readDraftOnboardingFlow(env: CloudflareEnv, locale: string, row: ActiveDraft | null, payload: StoredOnboardingDraftPayload | null) {
  return readNativeOnboardingFlow(env, locale, row && payload ? draftAnswers(row, payload) : emptyAnswers(), { validateSubdomain: false })
}

function onboardingSteps(flow: OnboardingFlow, locale: string): NonNullable<CatalogScreenDocument['steps']> {
  const t = (name: string, values?: Record<string, string | number>) => platformText(locale, `cms.${name}`, values)
  return flow.steps.map(({ id, action }, index) => ({
    id, title: t(STEP_TITLES[id]),
    progress: t('step_value_1_of_value_2', { value_1: index + 1, value_2: flow.steps.length }),
    next_label: t(action === 'commit' ? 'finish' : id === 'type' ? 'continue' : 'next'), fields: STEP_FIELDS[id].map(key),
    ...(id === 'location' ? { apply: [{ response_key: 'proposed_timezone', field: key('timezone') }, { response_key: 'proposed_currency', field: key('currency') }] } : {}),
  }))
}

/** The host visitors open a website at. */
const websiteHost = (env: CloudflareEnv, subdomain: string) => new URL(tenantOrganizationOrigin({
  platformDomain: env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '', freeOrganizationDomain: env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '', subdomain,
})).host

/** The address a business name gets: the one its saved draft chose, or the name's own, or the next free one when another website has it. */
async function nameAddress(env: CloudflareEnv, db: D1Database, base: Answers, name: string) {
  const wanted = name.trim() === base.name && base.subdomain?.trim().toLowerCase() || onboardingSubdomainCandidate(name)
  return wanted && await freeSystemSubdomain(env, db, wanted)
}

async function readSavedAnswers(db: D1Database, userId: string) {
  const plan = prepareActiveOnboardingDraft(userId, false)
  const stored = plan.read((await executeBatch(db, [plan.query]))[0]!)
  return stored ? draftAnswers(stored, parseStoredOnboardingDraftPayload(stored.payload_json)) : emptyAnswers()
}

/** The website address shown under the business name as it is typed. */
export async function readNameAddress(env: CloudflareEnv, db: D1Database, userId: string, name: string) {
  return { address: websiteHost(env, await nameAddress(env, db, await readSavedAnswers(db, userId), name)) }
}

/** The time zone Google Maps gives a typed address, in a country with several; none when the address names no place there. */
async function addressTimezone(env: CloudflareEnv, db: D1Database, userId: string, sent: z.infer<typeof sentAnswers>) {
  const lines = [sent.street_address, sent.city, sent.region, sent.postal_code].map(line => line.trim()).filter(Boolean)
  if (!lines.length || !env.GOOGLE_PLACES_API_KEY) return null
  if (!await incrementHourlyRateLimit(db, `rate:places-autocomplete:user:${userId}:${Math.floor(Date.now() / HOUR_MS)}`, 120, HOUR_MS)) throw new HTTPError({ statusCode: 429, message: 'Too many searches. Please try again later.', data: { code: 'RATE_LIMITED' } })
  const sessionToken = crypto.randomUUID()
  const [found] = await autocompletePlaces(env.GOOGLE_PLACES_API_KEY, [...lines, getPhoneCountry(sent.country)!.name].join(', ').slice(0, 200), sessionToken)
  if (!found) return null
  const place = await getPlaceDetails(env.GOOGLE_PLACES_API_KEY, found.google_place_id, { sessionToken, purpose: 'address' })
  return place.address?.regionCode === sent.country ? place.timezone : null
}

/** Website setup as one form in steps. The answers go under `answers`; the server checks each step before the next opens and saves the draft when the owner exits or finishes. */
export async function readOnboardingScreen(env: CloudflareEnv, locale: string, userId: string, found: ActiveDraft | null, returnTo?: string): Promise<CatalogScreenDocument> {
  const t = (name: string, values?: Record<string, string | number>) => platformText(locale, `cms.${name}`, values)
  const caption = (example: Example) => ({ image: example.image, caption: 'name' in example ? example.name : t(example.text) })
  // A draft whose discard stopped part-way still holds its pending site: the owner retries the discard, which reports what failed; nothing else cleans it up.
  if (found?.status === 'abandoned') {
    const message = t('website_draft_cleanup_is_incomplete_retry_discarding_this_draft')
    return { title: t(STEP_TITLES.type), presentation: dashboardPresentation, fields: [], groups: [{ id: 'draft', label: '' }],
      rows: [{ id: 'discard-incomplete', label: message, group: 'draft', icon: 'i-lucide-circle-alert', status: 'error',
        action: { kind: 'request', label: t('retry_discarding'), requests: [{ path: `/api/dashboard/onboarding/drafts/active?${new URLSearchParams({ draft: found.id, revision: found.updated_at })}`, method: 'DELETE' }] } }] }
  }
  const row = found
  const payload = row ? parseStoredOnboardingDraftPayload(row.payload_json) : null
  const answers = row && payload ? draftAnswers(row, payload) : emptyAnswers()
  const details = payload?.source.details
  const flow = await readOnboardingFlow(env, answers, { validateSubdomain: false })
  const locked = answers.savedSubdomain !== null && answers.savedSubdomain !== undefined
  const text = (name: string, label: string, value: string | null | undefined, extra: Partial<CatalogField> = {}): CatalogField => ({ key: key(name), label, kind: 'text', value: value ?? '', trim: true, optional: true, ...extra })
  const zone = answers.timezone || flow.proposedTimezone || ''
  const fields: CatalogField[] = [
    { key: key('vertical'), label: t(STEP_TITLES.type), kind: 'radio', value: answers.vertical ?? '',
      choices: ALL_VERTICALS.map(value => ({ value, label: t(BUSINESS_TYPES[value].label), ...BUSINESS_TYPES[value].description ? { description: t(BUSINESS_TYPES[value].description!) } : {} })),
      choice_preview: { previews: Object.fromEntries(ALL_VERTICALS.map(value => [value, caption(BUSINESS_TYPES[value].example)])), empty: caption(NEUTRAL_EXAMPLE) } },
    text('name', t('business_name'), answers.name, { optional: false,
      website_address: locked ? { address: websiteHost(env, answers.savedSubdomain!) } : { path: ADDRESS_PATH, suffix: websiteHost(env, 'a').slice(1) } }),
    { key: key('place_query'), label: t('import_from_google_maps'), kind: 'place', value: '', optional: true, placeholder: t('search_for_your_business'),
      place: { autocomplete_path: '/api/dashboard/google-places/autocomplete', details_path: '/api/dashboard/google-places/details', min_length: 3, attribution: 'Google Maps',
        empty_label: t('no_matching_places_on_google_maps'), no_address_label: t('this_result_has_no_street_address_choose_another_result_or_enter_it'),
        search_failed_label: t('google_maps_search_failed_try_again'), details_failed_label: t('could_not_load_that_place_from_google_maps_try_again'),
        targets: { name: key('name'), place_id: key('place_id'), address: key('street_address'), address_line_2: key('address_line_2'), city: key('city'),
          state: key('region'), zip_code: key('postal_code'), country: key('country'), timezone: key('timezone') } } },
    text('place_id', t('google_maps_place'), answers.placeId),
    { key: key('country'), label: t('country'), kind: 'select', joined: true, value: answers.country, clears: [key('timezone'), key('currency')],
      choices: listPhoneCountries().map(({ code, name }) => ({ value: code, label: name })) },
    text('street_address', t('street_address'), details?.street_address, { joined: true }),
    text('address_line_2', t('unit_floor_or_neighborhood'), details?.address_line_2, { joined: true }),
    text('city', t('city_or_town'), details?.city, { joined: true }),
    text('region', t('province_or_region'), details?.region, { joined: true }),
    text('postal_code', t('postal_code'), details?.postal_code, { joined: true }),
    { key: key('timezone'), label: t('time_zone'), kind: 'select', value: zone,
      choices: [...new Set([zone, ...TIMEZONE_OPTIONS])].filter(Boolean).map(value => ({ value, label: timezoneLabel(value) })) },
    { key: key('source_locale'), label: t('website_language'), kind: 'radio', value: answers.sourceLocale ?? '', disabled: locked,
      choices: PLATFORM_LOCALES.map(({ locale: value, label }) => ({ value, label })) },
    { key: key('currency'), label: t('pricing_currency'), kind: 'select', value: answers.currency ?? flow.proposedCurrency ?? '', choices: currencyChoices() },
    { key: key('confirmation_mode'), label: t(STEP_TITLES.booking), kind: 'radio', value: answers.confirmationMode ?? 'instant',
      choices: lodgingBookingChoices(locale).map(({ value, label, description }) => ({ value, label, description })) },
  ]
  return {
    title: t(STEP_TITLES[flow.resumeStep]), presentation: dashboardPresentation, rows: [], fields, steps: onboardingSteps(flow, locale), active_step: flow.resumeStep,
    save_label: t('finish'), back_step_label: t('back'), setup_progress_label: t('setup_progress'),
    commit: { kind: 'submit_request', path: STEP_PATH, method: 'POST', step_key: 'step', next_key: 'next', steps_key: 'steps', return_key: 'to', created_organization_key: 'organization_id',
      next_failed_label: t('the_server_did_not_return_a_setup_destination'),
      base: { ...(row ? { draft_id: row.id, revision: row.updated_at } : {}), ...(returnTo ? { return_to: returnTo } : {}) },
      exit: { label: t('save_and_exit'), base: { action: 'exit' }, empty: { field: key('vertical'), label: t('exit') } } },
  }
}

const sentAnswers = z.object({
  vertical: z.string(), name: z.string(), place_id: z.string(),
  country: z.string(), street_address: z.string(), address_line_2: z.string(), city: z.string(), region: z.string(), postal_code: z.string(),
  timezone: z.string(), source_locale: z.string().optional(), currency: z.string(), confirmation_mode: z.string(),
})
const stepRequest = z.object({
  step: z.enum(ONBOARDING_STEP_IDS), action: z.literal('exit').optional(), answers: sentAnswers,
  draft_id: z.string().optional(), revision: z.string().optional(), return_to: z.string().optional(),
})

const invalid = (message: string, field?: string): never => {
  throw new HTTPError({ statusCode: 422, message, data: { code: 'VALIDATION_ERROR', ...(field ? { field } : {}) } })
}

/**
 * One step of website setup. Moving on checks the step; Save & exit saves the draft; the last step saves it whole,
 * provisions the private website and activates it for the owner's session.
 */
export async function submitOnboardingStep(event: H3Event, env: CloudflareEnv, db: D1Database, userId: string, body: unknown) {
  const parsed = stepRequest.safeParse(body)
  if (!parsed.success) throw new HTTPError({ statusCode: 400, message: 'Send a website setup step and its answers', data: { code: 'INVALID_BODY' } })
  const { step, action, answers: sent, draft_id: draftId, revision, return_to } = parsed.data
  const exiting = action === 'exit'
  const to = onboardingReturnTarget(return_to) ?? WEBSITE_ONBOARDING_EXIT_PATH
  if (exiting && !sent.vertical) return { to }

  // A website that already exists keeps its address and language, which the form does not send.
  const base = await readSavedAnswers(db, userId)
  const placeId = sent.place_id.trim() || null
  const subdomain = base.savedSubdomain ? undefined : await nameAddress(env, db, base, sent.name)
  const flowAnswers = onboardingAnswers.safeParse({
    ...base, vertical: sent.vertical || null, source: placeId ? 'google_places' : 'manual', placeId, name: sent.name, subdomain,
    sourceLocale: sent.source_locale === undefined ? base.sourceLocale : sent.source_locale || null,
    country: sent.country, timezone: sent.timezone, currency: sent.currency || null, confirmationMode: sent.confirmation_mode || null, pausedStep: undefined,
  })
  if (!flowAnswers.success) throw new HTTPError({ statusCode: 400, message: 'Choose from the website setup options', data: { code: 'INVALID_BODY' } })
  const answers = flowAnswers.data
  const flow = onboardingFlow(answers, { subdomainTaken: false })
  const current = flow.steps.find(entry => entry.id === step)
  const finishing = !exiting && current?.action === 'commit'

  const locale = applicationLocale(event)
  const t = (name: string) => platformText(locale, `cms.${name}`)
  if (!exiting) {
    if (current ? !current.canAdvance : step !== 'timezone') invalid(t('answer_this_question_to_continue'))
    if (!finishing) {
      const following = ONBOARDING_STEP_IDS.slice(ONBOARDING_STEP_IDS.indexOf(step) + 1).find(id => flow.steps.some(entry => entry.id === id))
      if (!following) invalid(t('there_is_no_step_after_this_one'))
      return { next: following, proposed_timezone: step === 'location' && !flow.proposedTimezone && !sent.timezone ? await addressTimezone(env, db, userId, sent) : null, proposed_currency: flow.proposedCurrency, steps: onboardingSteps(flow, locale) }
    }
    if (!flow.canFinish) invalid(t('finish_the_earlier_questions_first'))
  }

  const complete = flow.canFinish && (!exiting || current?.action === 'commit')
  const { row } = await saveOnboardingDraft(env, db, userId, {
    draft_id: draftId, updated_at: revision ?? null,
    source_type: answers.source ?? 'manual', google_place_id: answers.placeId,
    name: answers.name.trim(), subdomain: complete ? subdomain : base.savedSubdomain || answers.name.trim() === base.name ? undefined : null, vertical: answers.vertical,
    partial: !complete || undefined, paused_step: complete ? undefined : step,
    details: {
      name: answers.name.trim(), country: sent.country.trim().toUpperCase(),
      city: sent.city.trim() || null, street_address: sent.street_address.trim() || null, address_line_2: sent.address_line_2.trim() || null,
      region: sent.region.trim() || null, postal_code: sent.postal_code.trim() || null,
      timezone: sent.timezone.trim() || (complete ? flow.proposedTimezone : null),
      currency: sent.currency.trim() || (complete ? flow.proposedCurrency : null),
      source_locale: sent.source_locale === undefined ? undefined : sent.source_locale || null,
      confirmation_mode: sent.confirmation_mode || null,
    },
  })
  if (exiting) return { to }
  const activated = await activateOnboardingDraftAndRoute(event, env, db, { userId, draftId: row.id, updated_at: row.updated_at })
  return { to: activated.next_url, organization_id: activated.organization_id }
}
