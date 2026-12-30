import { HTTPError, type H3Event } from 'nitro'
import { z } from 'zod'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { validatedInternalPath } from '~/shared/auth/return-target'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { currencyChoices } from '~/shared/currencies'
import { lodgingBookingChoices } from '~/shared/lodging-booking'
import { ONBOARDING_STEP_IDS, WEBSITE_ONBOARDING_EXIT_PATH, WEBSITE_ONBOARDING_PATH, onboardingSubdomainCandidate, type OnboardingStepId } from '~/shared/onboarding-flow'
import { PLATFORM_LOCALES, platformText } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'
import { ADDRESS_LABELS, addressFields } from '~/server/utils/address-fields'
import { isValidTimezone, timezoneLabel } from '~/utils/timezone'
import { TIMEZONE_OPTIONS } from '~/utils/timezone-options'
import { listPhoneCountries } from '~/utils/phone'
import { ALL_VERTICALS, type OrganizationVertical } from '~/utils/vertical-copy'
import { executeBatch, type BatchQuery } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { activateOnboardingDraftAndRoute } from '~/server/utils/onboarding-activation'
import { saveOnboardingDraft } from '~/server/utils/onboarding-apply'
import { onboardingAnswers, onboardingFlow, readOnboardingFlow, type OnboardingFlow } from '~/server/utils/onboarding-flow'
import { freeSystemSubdomain, prepareFreeSystemSubdomain } from '~/server/utils/domains'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'
import { parseStoredOnboardingDraftPayload, prepareActiveOnboardingDraft, type SavedOnboardingDraft, type StoredOnboardingDraftPayload } from '~/server/utils/onboarding-drafts'
import { deleteAbandonedDraftTenant } from '~/server/utils/tenant-deletion'

type ActiveDraft = NonNullable<ReturnType<ReturnType<typeof prepareActiveOnboardingDraft>['read']>>
type Answers = z.infer<typeof onboardingAnswers>

const STEP_TITLES: Record<OnboardingStepId, string> = {
  type: 'what_kind_of_business_do_you_run', business: 'what_s_your_business_called', location: 'where_is_your_business_based', timezone: 'what_time_zone_do_you_use',
  language: 'what_language_is_your_website_in', currency: 'what_currency_do_you_price_in', booking: 'pick_your_booking_settings',
}

/** A website on Blawby: a business's own, by its name, or a neutral one in the catalog's words. */
type Example = { image: string } & ({ name: string } | { text: string })

/** Each business type, and the website on Blawby it stands for, drawn under the choices when it is a business's own. */
const BUSINESS_TYPES: Record<OrganizationVertical, { label: string; icon: string; example: Example }> = {
  restaurant: { label: 'restaurant_cafe_or_bar', icon: 'i-lucide-utensils', example: { name: 'Kikuzuki', image: '/images/products/kikuzuki.png' } },
  experience: { label: 'experience_or_activity', icon: 'i-lucide-ticket', example: { name: 'Pottery House Krabi', image: '/images/products/pottery-house-website.webp' } },
  service: { label: 'law_firm_or_legal_practice', icon: 'i-lucide-briefcase', example: { name: 'North Carolina Legal Services', image: '/images/products/ncls.jpg' } },
  lodging: { label: 'lodging_or_vacation_rentals', icon: 'i-lucide-house', example: { name: 'Saltleaf Stays', image: '/images/products/saltleaf-stays-website.webp' } },
  agency: { label: 'agency', icon: 'i-lucide-pen-tool',
    example: { text: 'your_agency_website', image: '/images/website/onboarding-neutral.webp' } },
}
const NEUTRAL_EXAMPLE: Example = { text: 'your_business_website', image: '/images/website/onboarding-neutral.webp' }

const emptyAnswers = (): Answers => onboardingAnswers.parse({ vertical: null, source: null, placeId: null, name: '', sourceLocale: null, country: '', timezone: '', currency: null })

/** A dashboard path the owner came from, which Save & exit returns to. Onboarding and the native app shell are not places to return to. */
function onboardingReturnTarget(value: unknown) {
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
  type: ['vertical'], business: ['name'], location: ['address_search', 'country', 'street_address', 'address_line_2', 'sublocality', 'city', 'region', 'postal_code'],
  timezone: ['timezone'], language: ['source_locale'], currency: ['currency'], booking: ['confirmation_mode'],
}

type StepField = 'name' | 'subdomain' | 'country' | 'streetAddress' | 'addressLine2' | 'city' | 'region' | 'postalCode' | 'timezone' | 'sourceLocale' | 'currency'
const FIELD_LABELS: Record<StepField, string> = {
  name: 'business_name', subdomain: 'website_address', country: ADDRESS_LABELS.country, streetAddress: ADDRESS_LABELS.street_address, addressLine2: ADDRESS_LABELS.address_line_2,
  city: ADDRESS_LABELS.city, region: ADDRESS_LABELS.region, postalCode: ADDRESS_LABELS.postal_code, timezone: 'time_zone', sourceLocale: 'website_language', currency: 'pricing_currency',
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
      nextLabel: t(step.action === 'commit' ? 'finish' : 'next'),
      fields: fields[step.id].map(field => ({ key: field, label: t(FIELD_LABELS[field]) })) })),
    exitLabel: t(answers.vertical ? 'save_and_exit' : 'exit'), backLabel: t('back'),
    neutralWebsiteExample: named(NEUTRAL_EXAMPLE),
    businessLookup: { importLabel: t('import_from_google_maps'), manualLabel: t('enter_details_manually'), searchPlaceholder: t('search_for_your_business') },
    countries: listPhoneCountries(), currencies: currencyChoices(),
    timezones: [...new Set([...isValidTimezone(zone) ? [zone] : [], ...TIMEZONE_OPTIONS])].map(value => ({ value, label: timezoneLabel(value) })),
    bookingChoices: answers.vertical === 'lodging' ? lodgingBookingChoices(locale) : [],
    languages: PLATFORM_LOCALES.map(({ locale: value, label }) => ({ value, label })),
    businessTypes: ALL_VERTICALS.map(value => ({ value, label: t(BUSINESS_TYPES[value].label), icon: BUSINESS_TYPES[value].icon, example: named(BUSINESS_TYPES[value].example) })),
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
    ...(index > 0 && { back_label: t('back') }),
    next_label: t(action === 'commit' ? 'finish' : 'next'), fields: STEP_FIELDS[id].map(key),
    ...(id === 'location' ? { apply: { response_key: 'proposed_currency', field: key('currency') } } : {}),
  }))
}

/** The host visitors open a website at. */
const websiteHost = (env: CloudflareEnv, subdomain: string) => new URL(tenantOrganizationOrigin({
  platformDomain: env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '', freeOrganizationDomain: env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '', subdomain,
})).host

type SavedAnswers = ReturnType<ReturnType<typeof prepareSavedAnswers>['read']>
/** The address somebody supplied for the saved draft, which stays its own while the business keeps its name. */
const suppliedAddress = ({ answers, derived }: SavedAnswers, name: string) => !derived && name.trim() === answers.name && answers.subdomain?.trim().toLowerCase() || null

/** The owner's saved draft as the form reads it. */
function prepareSavedAnswers(userId: string) {
  const plan = prepareActiveOnboardingDraft(userId, false)
  return {
    query: plan.query,
    read(active: D1Result) {
      const stored = plan.read(active)
      const payload = stored && parseStoredOnboardingDraftPayload(stored.payload_json)
      return { draftId: stored?.id ?? null, derived: payload?.address_derived === true, answers: stored && payload ? draftAnswers(stored, payload) : emptyAnswers() }
    },
  }
}

/** The website address shown under the business name as it is typed. */
export async function readNameAddress(env: CloudflareEnv, db: D1Database, userId: string, name: string) {
  const draft = prepareSavedAnswers(userId)
  const availability = prepareFreeSystemSubdomain(env, onboardingSubdomainCandidate(name))
  const [active, collisions] = await executeBatch(db, [draft.query, availability.query])
  const saved = draft.read(active!)
  const subdomain = suppliedAddress(saved, name) ?? availability.read(collisions!.results, saved.draftId)
  return { address: websiteHost(env, subdomain) }
}

const newDraftId = z.uuid()

/**
 * Website setup at the address that names its draft, which is what a reload or a second Finish after a lost answer finds it by: a finished
 * draft opens its business, and an address naming no draft of this owner's moves to the one that does. The released apps name none and get the form.
 */
export function prepareOnboardingScreen(env: CloudflareEnv, locale: string, user: string | BatchQuery, params: URLSearchParams) {
  const active = prepareActiveOnboardingDraft(user, true)
  const owner = typeof user === 'string' ? { query: '?', params: [user] } : user
  const draftId = params.get('draft')
  const returnTo = onboardingReturnTarget(params.get('returnTo'))
  const named = { query: `SELECT d.status, o.slug FROM onboarding_drafts d LEFT JOIN organization o ON o.id = d.organization_id
      AND EXISTS (SELECT 1 FROM member WHERE organizationId = o.id AND userId = d.user_id)
    WHERE d.id = ? AND d.user_id = ${owner.query}`, params: [draftId, ...owner.params ?? []] }
  return { queries: [active.query, named], async read(userId: string, [activeRows, namedRows]: D1Result[]): Promise<CatalogScreenDocument> {
    const found = active.read(activeRows!)
    const existing = namedRows!.results[0] as { status: string; slug: string | null } | undefined
    const moved = (redirect_to: string): CatalogScreenDocument => ({ title: '', presentation: dashboardPresentation, rows: [], fields: [], redirect_to })
    if (existing?.status === 'committed' && existing.slug) return moved(`/dashboard/${encodeURIComponent(existing.slug)}`)
    if (draftId !== null && (found ? found.id !== draftId : existing || !newDraftId.safeParse(draftId).success)) {
      return moved(`${WEBSITE_ONBOARDING_PATH}?${new URLSearchParams({ draft: found?.id ?? crypto.randomUUID(), ...returnTo ? { returnTo } : {} })}`)
    }
    return readOnboardingScreen(env, locale, userId, found, draftId, returnTo)
  } }
}

/** Website setup as one form in steps. The answers go under `answers`; the server checks each step before the next opens and saves the draft when the owner exits or finishes. */
async function readOnboardingScreen(env: CloudflareEnv, locale: string, userId: string, found: ActiveDraft | null, draftId: string | null, returnTo?: string): Promise<CatalogScreenDocument> {
  const t = (name: string, values?: Record<string, string | number>) => platformText(locale, `cms.${name}`, values)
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
      choices: ALL_VERTICALS.map(value => ({ value, label: t(BUSINESS_TYPES[value].label) })),
      choice_preview: { previews: Object.fromEntries(ALL_VERTICALS.flatMap((value) => {
        const { example } = BUSINESS_TYPES[value]
        return 'name' in example ? [[value, { image: example.image, caption: example.name }]] : []
      })) } },
    text('name', t('business_name'), answers.name, { optional: false, hide_label: true,
      website_address: locked ? { address: websiteHost(env, answers.savedSubdomain!) } : { path: ADDRESS_PATH, suffix: websiteHost(env, 'a').slice(1) } }),
    text('place_id', t('google_maps'), answers.placeId),
    ...addressFields(locale, {
      keys: { country: key('country'), line: at => key(at ? 'address_line_2' : 'street_address'), sublocality: key('sublocality'), city: key('city'), region: key('region'), postal_code: key('postal_code') },
      value: { country: answers.country, lines: [details?.street_address ?? '', details?.address_line_2 ?? ''], sublocality: details?.sublocality || null, city: details?.city, region: details?.region, postal_code: details?.postal_code },
      required: [], confirm: true, search: { key: key('address_search') },
      // The search finds businesses too, and a business chosen there brings what Google Maps says about it when the draft is saved.
      targets: { place_id: key('place_id'), timezone: key('timezone') }, place: { purpose: undefined },
      clears: part => part === 'country' ? [key('timezone'), key('currency')] : [],
    }),
    { key: key('timezone'), label: t('time_zone'), hide_label: true, kind: 'select', value: zone,
      choices: [...new Set([zone, ...TIMEZONE_OPTIONS])].filter(Boolean).map(value => ({ value, label: timezoneLabel(value) })) },
    { key: key('source_locale'), label: t('website_language'), hide_label: true, kind: 'radio', value: answers.sourceLocale ?? '', disabled: locked,
      choices: PLATFORM_LOCALES.map(({ locale: value, label }) => ({ value, label })) },
    { key: key('currency'), label: t('pricing_currency'), hide_label: true, kind: 'select', value: answers.currency ?? flow.proposedCurrency ?? '', choices: currencyChoices() },
    { key: key('confirmation_mode'), label: t(STEP_TITLES.booking), kind: 'radio', value: answers.confirmationMode ?? 'instant',
      choices: lodgingBookingChoices(locale).map(({ value, label, description }) => ({ value, label, description })) },
  ]
  return {
    title: t(STEP_TITLES[flow.resumeStep]), presentation: dashboardPresentation, rows: [], fields, steps: onboardingSteps(flow, locale), active_step: flow.resumeStep,
    save_label: t('finish'), back_step_label: t('back'), setup_progress_label: t('setup_progress'),
    error_messages: { ONBOARDING_DRAFT_CHANGED: platformText(locale, 'forms.questions_changed') },
    commit: { kind: 'submit_request', path: STEP_PATH, method: 'POST', step_key: 'step', next_key: 'next', steps_key: 'steps', return_key: 'to', created_organization_key: 'organization_id',
      next_failed_label: t('the_server_did_not_return_a_setup_destination'),
      // Another save, or a Finish still running, moved the draft on: the form reads it again, which opens the business if it is finished and otherwise lets the same answers be sent.
      refresh_on_refusal: ['ONBOARDING_DRAFT_CHANGED'],
      base: { ...(row ? { draft_id: row.id, revision: row.updated_at } : draftId ? { draft_id: draftId } : {}), ...(returnTo ? { return_to: returnTo } : {}) },
      exit: { label: t('save_and_exit'), base: { action: 'exit' }, empty: { field: key('vertical'), label: t('exit') } } },
  }
}

const sentAnswers = z.object({
  vertical: z.string(), name: z.string(), place_id: z.string(),
  country: z.string(), street_address: z.string(), address_line_2: z.string(), sublocality: z.string().optional(), city: z.string(), region: z.string(), postal_code: z.string(),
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
  // Without a revision the form was opened before its draft was saved: the draft is this form's own, or is still to be made.
  const draft = prepareSavedAnswers(userId)
  const [active, named] = await executeBatch(db, [draft.query, ...(draftId ? [{ query: 'SELECT status, updated_at FROM onboarding_drafts WHERE id = ? AND user_id = ?', params: [draftId, userId] }] : [])])
  const saved = draft.read(active!)
  const own = named?.results[0] as Pick<SavedOnboardingDraft, 'status' | 'updated_at'> | undefined
  if (draftId && own?.status === 'committed') {
    const activated = await activateOnboardingDraftAndRoute(event, env, db, { userId, draftId, updated_at: own.updated_at })
    return { to: activated.next_url, organization_id: activated.organization_id }
  }
  const makes = !own && !revision && draftId
  if (makes && !newDraftId.safeParse(draftId).success) throw new HTTPError({ statusCode: 400, message: 'Send a website setup step and its answers', data: { code: 'INVALID_BODY' } })

  // A website that already exists keeps its address and language, which the form does not send.
  const base = saved.answers
  const placeId = sent.place_id.trim() || null
  const supplied = suppliedAddress(saved, sent.name)
  const candidate = onboardingSubdomainCandidate(sent.name)
  const subdomain = base.savedSubdomain ? undefined : supplied ?? (candidate && await freeSystemSubdomain(env, db, candidate, saved.draftId))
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
      return { next: following, proposed_currency: flow.proposedCurrency, steps: onboardingSteps(flow, locale) }
    }
    if (!flow.canFinish) invalid(t('finish_the_earlier_questions_first'))
  }

  const complete = flow.canFinish && (!exiting || current?.action === 'commit')
  const { row } = await saveOnboardingDraft(env, db, userId, {
    draft_id: makes ? undefined : draftId, updated_at: revision ?? own?.updated_at ?? null,
    source_type: answers.source ?? 'manual', google_place_id: answers.placeId,
    name: answers.name.trim(), subdomain: base.savedSubdomain || supplied ? undefined : complete ? '' : null, vertical: answers.vertical,
    partial: !complete || undefined, paused_step: complete ? undefined : step,
    details: {
      name: answers.name.trim(), country: sent.country.trim().toUpperCase(),
      city: sent.city.trim() || null, street_address: sent.street_address.trim() || null, address_line_2: sent.address_line_2.trim() || null, sublocality: sent.sublocality?.trim() || null,
      region: sent.region.trim() || null, postal_code: sent.postal_code.trim() || null,
      timezone: sent.timezone.trim() || (complete ? flow.proposedTimezone : null),
      currency: sent.currency.trim() || (complete ? flow.proposedCurrency : null),
      source_locale: sent.source_locale === undefined ? undefined : sent.source_locale || null,
      confirmation_mode: sent.confirmation_mode || null,
    },
  }, makes || undefined)
  if (exiting) return { to }
  const activated = await activateOnboardingDraftAndRoute(event, env, db, { userId, draftId: row.id, updated_at: row.updated_at })
  return { to: activated.next_url, organization_id: activated.organization_id }
}
