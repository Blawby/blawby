import { HTTPError, type H3Event } from 'nitro'
import { z } from 'zod'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { validatedInternalPath } from '~/shared/auth/return-target'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { currencyChoices } from '~/shared/currencies'
import { lodgingBookingChoices } from '~/shared/lodging-booking'
import { ONBOARDING_STEP_IDS, WEBSITE_ONBOARDING_EXIT_PATH, type OnboardingStepId } from '~/shared/onboarding-flow'
import { PLATFORM_LOCALES, platformText } from '~/shared/platform-locales'
import { TIMEZONE_OPTIONS, timezoneLabel } from '~/utils/timezone'
import { listPhoneCountries } from '~/utils/phone'
import { ALL_VERTICALS, type OrganizationVertical } from '~/utils/vertical-copy'
import { executeBatch } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { activateOnboardingDraftAndRoute } from '~/server/utils/onboarding-activation'
import { saveOnboardingDraft } from '~/server/utils/onboarding-apply'
import { onboardingAnswers, readOnboardingFlow, type OnboardingFlow } from '~/server/utils/onboarding-flow'
import { parseStoredOnboardingDraftPayload, prepareActiveOnboardingDraft, type StoredOnboardingDraftPayload } from '~/server/utils/onboarding-drafts'
import { deleteAbandonedDraftTenant } from '~/server/utils/tenant-deletion'

type ActiveDraft = NonNullable<ReturnType<ReturnType<typeof prepareActiveOnboardingDraft>['read']>>
type Answers = z.infer<typeof onboardingAnswers>

const STEP_TEXT: Record<OnboardingStepId, { title: string; detail?: string }> = {
  type: { title: 'What kind of business do you run?' },
  business: { title: 'What’s your business called?' },
  location: { title: 'Where is your business based?' },
  timezone: { title: 'What time zone do you use?' },
  language: { title: 'What language is your website in?' },
  currency: { title: 'What currency do you price in?' },
  booking: { title: 'Pick your booking settings', detail: 'You can change this anytime.' },
}

const BUSINESS_TYPES: Record<OrganizationVertical, { label: string; description?: string; icon: string }> = {
  restaurant: { label: 'Restaurant, café or bar', icon: 'i-lucide-utensils' },
  experience: { label: 'Experience or activity', icon: 'i-lucide-ticket' },
  service: { label: 'Law firm or legal practice', icon: 'i-lucide-briefcase' },
  lodging: { label: 'Lodging or vacation rentals', icon: 'i-lucide-house' },
  agency: { label: 'Agency', description: 'Agencies, studios, consultants and creators: a website, blog, case studies and video, with a contact form.', icon: 'i-lucide-pen-tool' },
}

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
const key = (name: string) => `answers.${name}`

/** Website setup as one form in steps. The answers go under `answers`; the server checks each step before the next opens and saves the draft when the owner exits or finishes. */
export async function readOnboardingScreen(env: CloudflareEnv, locale: string, userId: string, found: ActiveDraft | null, returnTo?: string): Promise<CatalogScreenDocument> {
  const t = (name: string, values?: Record<string, string | number>) => platformText(locale, `cms.${name}`, values)
  // A draft whose discard stopped part-way still holds its pending site: the owner retries the discard, which reports what failed; nothing else cleans it up.
  if (found?.status === 'abandoned') {
    const message = 'Website draft cleanup is incomplete. Retry discarding this draft.'
    return { title: STEP_TEXT.type.title, presentation: dashboardPresentation, fields: [], groups: [{ id: 'draft', label: '' }],
      rows: [{ id: 'discard-incomplete', label: message, group: 'draft', icon: 'i-lucide-circle-alert', status: 'error',
        action: { kind: 'request', label: 'Retry discarding', requests: [{ path: `/api/dashboard/onboarding/drafts/active?${new URLSearchParams({ draft: found.id, revision: found.updated_at })}`, method: 'DELETE' }] } }] }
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
    { key: key('vertical'), label: STEP_TEXT.type.title, kind: 'radio', value: answers.vertical ?? '',
      choices: ALL_VERTICALS.map(value => ({ value, ...BUSINESS_TYPES[value] })) },
    text('name', 'Business name', answers.name, { optional: false }),
    { key: key('place_query'), label: 'Import from Google Maps', kind: 'place', value: '', optional: true, placeholder: 'Search for your business',
      place: { autocomplete_path: '/api/dashboard/google-places/autocomplete', details_path: '/api/dashboard/google-places/details', min_length: 3, attribution: 'Google Maps',
        empty_label: t('no_matching_places_on_google_maps'), no_address_label: t('this_result_has_no_street_address_choose_another_result_or_enter_it'),
        search_failed_label: t('google_maps_search_failed_try_again'), details_failed_label: t('could_not_load_that_place_from_google_maps_try_again'),
        targets: { name: key('name'), place_id: key('place_id'), address: key('street_address'), address_line_2: key('address_line_2'), city: key('city'),
          state: key('region'), zip_code: key('postal_code'), country: key('country'), timezone: key('timezone') } } },
    text('place_id', 'Google Maps place', answers.placeId),
    text('subdomain', 'Website address', answers.savedSubdomain ?? answers.subdomain, { disabled: locked,
      hint: `Use letters A–Z, numbers, or hyphens.${flow.includedDomain ? ` .${flow.includedDomain}` : ''}`, max_length: 63 }),
    { key: key('country'), label: 'Country', kind: 'select', value: answers.country, clears: [key('timezone'), key('currency')],
      choices: listPhoneCountries().map(({ code, name }) => ({ value: code, label: name })) },
    text('street_address', 'Street address', details?.street_address),
    text('address_line_2', 'Unit, floor, or neighborhood', details?.address_line_2),
    text('city', 'City or town', details?.city),
    text('region', 'Province or region', details?.region),
    text('postal_code', 'Postal code', details?.postal_code),
    { key: key('timezone'), label: 'Time zone', kind: 'select', value: zone,
      choices: [...new Set([zone, ...TIMEZONE_OPTIONS])].filter(Boolean).map(value => ({ value, label: timezoneLabel(value) })) },
    { key: key('source_locale'), label: 'Website language', kind: 'radio', value: answers.sourceLocale ?? '', disabled: locked,
      choices: PLATFORM_LOCALES.map(({ locale: value, label }) => ({ value, label, icon: 'i-lucide-languages' })) },
    { key: key('currency'), label: 'Pricing currency', kind: 'select', value: answers.currency ?? flow.proposedCurrency ?? '', choices: currencyChoices() },
    { key: key('confirmation_mode'), label: STEP_TEXT.booking.title, kind: 'radio', value: answers.confirmationMode ?? '',
      choices: lodgingBookingChoices(locale).map(({ value, label, description, icon }) => ({ value, label, description, icon })) },
  ]
  const stepFields: Record<OnboardingStepId, string[]> = {
    type: ['vertical'], business: ['name', 'place_query', 'subdomain'], location: ['country', 'street_address', 'address_line_2', 'city', 'region', 'postal_code'],
    timezone: ['timezone'], language: ['source_locale'], currency: ['currency'], booking: ['confirmation_mode'],
  }
  const steps = ONBOARDING_STEP_IDS.map((id, index): NonNullable<CatalogScreenDocument['steps']>[number] => ({
    id, ...STEP_TEXT[id], progress: t('step_value_1_of_value_2', { value_1: index + 1, value_2: ONBOARDING_STEP_IDS.length }),
    next_label: id === 'type' ? 'Continue' : id === 'booking' ? 'Finish' : 'Next', fields: stepFields[id].map(key),
    ...(id === 'location' ? { apply: { response_key: 'proposed_currency', field: key('currency') } } : {}),
    ...(id === 'currency' ? { finish: { label: 'Finish', when: [{ field: key('vertical'), values: ALL_VERTICALS.filter(vertical => vertical !== 'lodging') }] } } : {}),
  }))
  return {
    title: STEP_TEXT[flow.resumeStep].title, presentation: dashboardPresentation, rows: [], fields, steps, active_step: flow.resumeStep,
    save_label: 'Finish', back_step_label: 'Back',
    commit: { kind: 'submit_request', path: STEP_PATH, method: 'POST', step_key: 'step', next_key: 'next', return_key: 'to', created_organization_key: 'organization_id',
      next_failed_label: t('the_server_did_not_return_a_setup_destination'),
      base: { ...(row ? { draft_id: row.id, revision: row.updated_at } : {}), ...(returnTo ? { return_to: returnTo } : {}) },
      exit: { label: 'Save & exit', base: { action: 'exit' }, empty: { field: key('vertical'), label: 'Exit' } } },
  }
}

const sentAnswers = z.object({
  vertical: z.string(), name: z.string(), place_id: z.string(), subdomain: z.string().optional(),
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
  const plan = prepareActiveOnboardingDraft(userId, false)
  const stored = plan.read((await executeBatch(db, [plan.query]))[0]!)
  const base = stored ? draftAnswers(stored, parseStoredOnboardingDraftPayload(stored.payload_json)) : emptyAnswers()
  const placeId = sent.place_id.trim() || null
  const subdomain = base.savedSubdomain ? undefined : sent.subdomain?.trim() || undefined
  const flowAnswers = onboardingAnswers.safeParse({
    ...base, vertical: sent.vertical || null, source: placeId ? 'google_places' : 'manual', placeId, name: sent.name, subdomain,
    sourceLocale: sent.source_locale === undefined ? base.sourceLocale : sent.source_locale || null,
    country: sent.country, timezone: sent.timezone, currency: sent.currency || null, confirmationMode: sent.confirmation_mode || null, pausedStep: undefined,
  })
  if (!flowAnswers.success) throw new HTTPError({ statusCode: 400, message: 'Choose from the website setup options', data: { code: 'INVALID_BODY' } })
  const answers = flowAnswers.data
  const flow: OnboardingFlow = await readOnboardingFlow(env, answers, { validateSubdomain: true })
  const current = flow.steps.find(entry => entry.id === step)
  const finishing = !exiting && current?.action === 'commit'

  if (!exiting) {
    if (current ? !current.canAdvance : step !== 'timezone') invalid(flow.subdomainError ?? 'Answer this question to continue.')
    if (!finishing) {
      const following = ONBOARDING_STEP_IDS.slice(ONBOARDING_STEP_IDS.indexOf(step) + 1).find(id => flow.steps.some(entry => entry.id === id))
      if (!following) invalid('There is no step after this one.')
      return { next: following, proposed_currency: flow.proposedCurrency }
    }
    if (!flow.canFinish) invalid('Finish the earlier questions first.')
  }

  const complete = flow.canFinish && (!exiting || current?.action === 'commit')
  const { row } = await saveOnboardingDraft(env, db, userId, {
    draft_id: draftId, updated_at: revision ?? null,
    source_type: answers.source ?? 'manual', google_place_id: answers.placeId,
    name: answers.name.trim(), subdomain: sent.subdomain?.trim() || undefined, vertical: answers.vertical,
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
