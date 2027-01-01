import { HTTPError } from 'nitro'
import { execute, executeBatch, type DbClient } from '~/server/db'
import { parseOnboardingDraftPayload, type OnboardingDraftPayload } from '~/server/utils/onboarding-drafts'
import { writeMemberScheduling } from '~/server/domain/member-scheduling'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { majorAmountToMinor, minorAmountToMajor } from '~/shared/prices'
import type { OfferingSetupAnswer, OfferingSetupField, OfferingSetupResponse } from '~/shared/offering-setup'
import { catalogPath, firstPracticeAreaPath } from '~/server/utils/dashboard-links'
import { bookingConfigurationWriteError, firstBookableOpening, prepareProductBookingConfig, replaceWeeklySchedule, requireBookingConfig, setProductBookingConfig } from '~/server/utils/availability'
import type { CloudflareEnv } from '~/server/utils/auth'
import { createProduct, prepareProductLocation, productLocationWriteError, resolveVariantPrice, updateProduct } from '~/server/utils/product-management'
import { requireTrimmedProductString } from '~/server/utils/product-validation'
import { publishBusinessInvalidation } from '~/server/cloudflare/guest-inbox-events'
import { isValidTimezone, MINUTE_TIME_PATTERN } from '~/utils/timezone'
import { creationRequestHash } from '~/server/utils/organization-events'
import { answeredAddressFields, offeringAddressFields, offeringHasStreetAddress, saveOfferingAddress } from '~/server/utils/offering-address'
import {
  currencySymbol, invalidOfferingAnswer, offeringDestination, offeringField, offeringScreen, offeringSetupChanged,
  offeringTimezone, offeringToday, submittedValue, type OfferingSetupContext,
} from '~/server/utils/offering-setup'

const productKey = 'first-practice-area-setup'
const steps = ['name', 'description', 'meeting', 'office-address', 'attorney', 'profile', 'hours', 'duration', 'office-times', 'fee'] as const
type StepId = typeof steps[number]
type GuideProgress = NonNullable<OnboardingDraftPayload['first_practice_area_progress']>
const requestPolicy = { confirmation_mode: 'review', online_payment_required: false, default_capacity: 1, party_size_max: 1 } as const

function readPracticeArea(context: OfferingSetupContext, productId: string) {
  const { t } = context
  const product = context.read.product(productId)
  const { members, locations: offices, draft, currency, scopes } = context.read
  if (product.kind !== 'service' || !product.page?.path || product.order_url || product.publications.some(row => row.published)) return null
  const booking = product.booking
  const payload = draft ? parseOnboardingDraftPayload(draft.payload_json) : null
  const progress = payload?.first_practice_area_progress?.product_id === productId ? payload.first_practice_area_progress : { product_id: productId }
  const pendingAttorney = payload?.first_practice_area_attorney
  const attorney = members.find(member => member.id === (pendingAttorney?.product_id === productId ? pendingAttorney.member_id : booking?.assigned_member_id))
  const schedule = attorney?.scheduling
  const hasHours = Boolean(schedule?.timezone && schedule.weekly?.length)
  const profileReady = Boolean(schedule?.public_name?.trim() && schedule.public_approved === 1)
  const activeOffices = offices.filter(office => office.status === 'active')
  const offeredOffices = activeOffices.filter(candidate => product.locations.some(location => location.location_id === candidate.id && location.active))
  if (offeredOffices.length > 1) return null
  const office = offeredOffices[0]
  const officeRules = office ? context.read.rules.filter(row => row.product_id === productId && row.location_id === office.id) : []
  const officeTime = officeRules.length === 1 ? officeRules[0] : undefined
  const pendingMeeting = payload?.first_practice_area_meeting
  const format = (pendingMeeting?.product_id === productId ? pendingMeeting.format : undefined)
    ?? (booking?.held_online ? 'online' : office?.id)
  const scope = format === 'online' ? null : office?.id
  const officeReady = scope == null || offeringHasStreetAddress(office?.address ?? null)
  const providerConfigured = booking?.scheduling_mode === 'provider'
    && Boolean(attorney && booking.assigned_member_id === attorney.id) && booking.held_online === (scope === null)
  const variant = product.variants.find(candidate => candidate.active)
  if (!variant) throw new HTTPError({ statusCode: 409, statusMessage: t('offering_setup_practice_area_needs_consultation') })
  const price = scope === undefined ? null : resolveVariantPrice(variant, { currency, location_id: scope })
  const complete: Record<StepId, boolean> = {
    name: true,
    description: Boolean(product.description.trim()),
    meeting: Boolean(format),
    'office-address': officeReady,
    attorney: Boolean(attorney),
    profile: profileReady,
    hours: hasHours,
    duration: Boolean(booking?.duration_minutes),
    'office-times': !office || format === 'online' || Boolean(scopes.get(productId)?.has(office.id)),
    fee: price?.type === 'one_time' && providerConfigured && booking?.assigned_member_id === attorney?.id
      && booking?.confirmation_mode === 'review' && !booking.online_payment_required
      && booking.default_capacity === 1 && booking.party_size_max === 1 && booking.held_online === (format === 'online'),
  }
  const partialScopes = { 'office-address': scope === null ? undefined : office?.id, hours: attorney?.id, 'office-times': scope === null ? undefined : office?.id }
  for (const step of ['office-address', 'hours', 'office-times'] as const) {
    if (progress.partial?.[step] && progress.partial[step].scope_id === partialScopes[step]) complete[step] = false
  }
  return { product, booking, members, attorney, schedule, activeOffices, office, officeRules, officeTime, scope, format, variant, price, currency, draft, intake: payload?.source.details, progress, complete }
}

/** Find a bookable time before publishing the selected draft scope. */
async function hasDraftBookableTime(db: DbClient, input: {
  env: CloudflareEnv; organizationId: string; productId: string; locationId: string | null; durationMinutes?: number
}): Promise<boolean> {
  const config = await requireBookingConfig(db, input.organizationId, input.productId)
  return Boolean(await firstBookableOpening(db, input.env, { ...input, now: new Date().toISOString(), scope: 'editor' }, {
    prepared: { productId: input.productId, config: input.durationMinutes === undefined ? config : { ...config, duration_minutes: input.durationMinutes } },
  }))
}

export async function firstPracticeAreaSetup(context: OfferingSetupContext, productId: string | undefined, requested: string | undefined, answer: OfferingSetupAnswer | null): Promise<OfferingSetupResponse> {
  const { db, env, organizationId, orgSlug, actorId, locale, t } = context
  const actor = { actorId }
  const exitTo = context.exitTo ?? offeringToday(orgSlug)
  const start = firstPracticeAreaPath(orgSlug)
  if (!productId) {
    const areas = context.read.products.slice(0, 3)
    if (areas.length === 1 && areas[0]!.page?.path && !areas[0]!.order_url) {
      return answer?.action === 'exit' ? { to: exitTo } : { to: `${start}/${encodeURIComponent(areas[0]!.id)}`, guide: true }
    }
    if (areas.length) return { to: answer?.action === 'exit' ? exitTo : catalogPath(orgSlug) }
    if (!answer) return offeringScreen(t, {
      id: 'name', title: t('offering_setup_first_practice_area_prompt'),
      fields: [offeringField('name', t('offering_setup_practice_area_name'), 'text', '', { placeholder: t('offering_setup_practice_area_example'), max_length: PRODUCT_LIMITS.name })],
      index: 0, total: steps.length - 1, backTo: exitTo, exitTo,
    })
    if (answer.step !== 'name') throw offeringSetupChanged(t)
    const value = submittedValue(answer, 'name')
    if (!value && answer.action === 'exit') return { to: exitTo }
    const name = requireTrimmedProductString(value, 'practice area name', PRODUCT_LIMITS.name)
    const creation = context.read.creation(productKey)
    if (creation.productId) return answer.action === 'exit' ? { to: exitTo } : { to: `${start}/${encodeURIComponent(creation.productId)}`, guide: true }
    const product = await createProduct(db, { organizationId, env, actor, product: { kind: 'service', name, active: false }, publication: { published: false }, idempotencyKey: creation.key })
    return answer.action === 'exit' ? { to: exitTo } : { to: `${start}/${encodeURIComponent(product.id)}`, guide: true }
  }

  const guide = `${start}/${encodeURIComponent(productId)}`
  const stepPath = (id: StepId) => `${guide}?step=${id}`
  const state = readPracticeArea(context, productId)
  if (!state) return answer?.action === 'exit' ? { to: exitTo } : offeringDestination(orgSlug, 'service', productId)
  const { product, booking, attorney, members, schedule, office, activeOffices, officeRules, officeTime, scope, format, variant, currency, price, draft, intake, progress, complete } = state
  const resume = steps.find(step => !complete[step])
  if (!resume) return answer?.action === 'exit' ? { to: exitTo } : offeringDestination(orgSlug, 'service', productId)
  const applicable = steps.filter(step => {
    if (step === 'office-times') return Boolean(office) && format !== 'online'
    if (step === 'office-address') return Boolean(office) && format !== 'online'
      && (!complete[step] || progress.office_address_location_id === office?.id || requested === step)
    if (step === 'profile') return !complete[step] || progress.profile_member_id === attorney?.id || requested === step
    if (step === 'hours') return !complete[step] || progress.hours_member_id === attorney?.id || requested === step
    return true
  })
  const resumeIndex = applicable.indexOf(resume)
  const requestedIndex = applicable.findIndex(step => step === requested)
  const index = requestedIndex >= 0 && requestedIndex <= resumeIndex ? requestedIndex : resumeIndex
  const step = applicable[index]!
  const backTo = step === 'duration' && !applicable.includes('hours')
    ? stepPath('hours') : index > 0 ? stepPath(applicable[index - 1]!) : exitTo
  const weekdayFormat = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
  const weekdayChoices = Array.from({ length: 7 }, (_, day) => ({ value: String(day), label: weekdayFormat.format(new Date(Date.UTC(2024, 0, 7 + day))) }))
  const weekday = (value: number | undefined) => offeringField('weekday', t('offering_setup_day_of_week'), 'select', value?.toString(), { choices: weekdayChoices })
  const workingWindow = schedule?.weekly?.[0]
  const officeWeekday = officeTime?.weekday ?? (schedule?.timezone === office?.timezone && schedule?.weekly?.length === 1 ? workingWindow?.weekday : undefined)
  const officeIntake = office?.slug === 'main' ? intake : undefined
  const questions: Record<StepId, { title: string; detail?: string; fields: OfferingSetupField[] }> = {
    name: { title: t('offering_setup_first_practice_area_prompt'), fields: [
      offeringField('name', t('offering_setup_practice_area_name'), 'text', product.name, { placeholder: t('offering_setup_practice_area_example'), max_length: PRODUCT_LIMITS.name }),
    ] },
    description: { title: t('offering_setup_practice_area_description_prompt'), fields: [
      offeringField('description', t('description'), 'textarea', product.description, { max_length: PRODUCT_LIMITS.description }),
    ] },
    meeting: { title: t('offering_setup_consultation_location_prompt'), fields: [
      offeringField('meeting', t('meeting_format'), 'choice', format, { choices: [
        { value: 'online', label: t('online') }, ...activeOffices.map(row => ({ value: row.id, label: row.title })),
      ] }),
    ] },
    'office-address': {
      title: t('offering_setup_office_address_prompt'),
      fields: offeringAddressFields(context, office?.address ?? null, {
        country: officeIntake?.country, city: officeIntake?.city, region: officeIntake?.region, postalCode: officeIntake?.postal_code,
      }, progress.partial?.['office-address']?.scope_id === office?.id ? progress.partial?.['office-address']?.values : undefined),
    },
    attorney: { title: t('offering_setup_attorney_prompt'), fields: [
      offeringField('attorney', t('offering_setup_attorney'), 'choice', attorney?.id, { choices: members.map(row => ({ value: row.id, label: row.name })) }),
    ] },
    profile: { title: t('offering_setup_attorney_public_name_prompt'), fields: [
      offeringField('profile', t('offering_setup_public_name'), 'text', schedule?.public_name ?? attorney?.name, { max_length: 100 }),
    ] },
    hours: { title: t('offering_setup_attorney_hours_prompt'), fields: [
      weekday(workingWindow?.weekday),
      offeringField('start', t('start_time'), 'time', workingWindow?.start),
      offeringField('end', t('end_time'), 'time', workingWindow?.end),
      offeringTimezone(t, schedule?.timezone ?? office?.timezone ?? intake?.timezone ?? ''),
    ] },
    duration: {
      title: t('offering_setup_consultation_duration_prompt'),
      fields: [offeringField('duration', t('duration_in_minutes'), 'number', booking?.duration_minutes?.toString(), { min: 1 })],
    },
    'office-times': {
      title: t('offering_setup_office_time_prompt'),
      detail: office?.title,
      fields: [weekday(officeWeekday), offeringField('start', t('start_time'), 'time', officeTime?.start_time)],
    },
    fee: { title: t('offering_setup_consultation_fee_prompt'), detail: t('offering_setup_free_consultation_fee'), fields: [
      offeringField('fee', t('offering_setup_consultation_fee'), 'money', price ? minorAmountToMajor(price.unit_amount, currency) : '', { min: 0, symbol: currencySymbol(currency) }),
    ] },
  }
  const partialScope = step === 'hours' ? attorney?.id : step === 'office-address' || step === 'office-times' ? office?.id : undefined
  const partialStep = step === 'office-address' || step === 'hours' || step === 'office-times' ? step : undefined
  const partial = partialStep && progress.partial?.[partialStep]
  const matchingPartial = partial && partial.scope_id === partialScope ? partial : undefined
  const question = questions[step]
  const fields = matchingPartial ? question.fields.map(field => ({
    ...field, value: matchingPartial.values[field.key] ?? field.value,
  })) : question.fields
  const location = (step === 'office-address' || step === 'office-times') && office
    ? context.read.fullLocations.get(office.id) ?? null
    : null
  const locationRevision = typeof location?.updated_at === 'string' ? location.updated_at : undefined
  const revision = await creationRequestHash({
    productId, step, productRevision: product.updated_at, booking, format, scope,
    attorneyId: attorney?.id, schedulingRevision: schedule?.updated_at, locationRevision, progress,
    officeRules: step === 'office-times' ? officeRules : undefined,
  })
  if (!answer) return offeringScreen(t, { id: step, ...question, fields, index, total: applicable.length, backTo, exitTo, revision })
  if (answer.step !== step || answer.revision !== revision) throw offeringSetupChanged(t)
  const exit = answer.action === 'exit'
  const value = submittedValue(answer, step)
  const target = { db, env, organizationId, productId, actor }
  const memberActor = { env, organizationId, userId: actorId }
  const update = (patch: Parameters<typeof updateProduct>[1]['patch']) => updateProduct(db, { ...target, patch: { ...patch, updated_at: product.updated_at } })
  const configure = (patch: Parameters<typeof setProductBookingConfig>[1]['patch']) => setProductBookingConfig(db, { ...target, actorId, patch })
  function draftWrite(field: 'first_practice_area_meeting' | 'first_practice_area_attorney', data: Record<string, string> | null) {
    if (!draft) throw new HTTPError({ statusCode: 409, statusMessage: t('offering_setup_firm_draft_unavailable') })
    const value = data ? JSON.stringify({ product_id: productId, ...data }) : null
    return {
      query: "UPDATE onboarding_drafts SET payload_json = CASE WHEN ? IS NULL THEN json_remove(payload_json, ?) ELSE json_set(payload_json, ?, json(?)) END WHERE id = ? AND organization_id = ? AND status = 'committed'",
      params: [value, `$.${field}`, `$.${field}`, value, draft.id, organizationId],
    }
  }
  async function saveDraft(field: Parameters<typeof draftWrite>[0], data: Parameters<typeof draftWrite>[1]) {
    const { query, params } = draftWrite(field, data)
    const changed = await execute(db, query, params)
    if (changed.meta.changes !== 1) throw offeringSetupChanged(t)
  }
  async function saveProgress(patch: Partial<GuideProgress>) {
    if (!draft) throw new HTTPError({ statusCode: 409, statusMessage: t('offering_setup_firm_draft_unavailable') })
    const current = parseOnboardingDraftPayload(draft.payload_json).first_practice_area_progress
    const changed = await execute(db, `UPDATE onboarding_drafts
      SET payload_json = json_set(payload_json, '$.first_practice_area_progress', json(?))
      WHERE id = ? AND organization_id = ? AND status = 'committed'
        AND json_extract(payload_json, '$.first_practice_area_progress') IS ?`,
    [JSON.stringify({ ...progress, ...patch }), draft.id, organizationId, current ? JSON.stringify(current) : null])
    if (changed.meta.changes !== 1) throw offeringSetupChanged(t)
  }

  if (exit && fields.some(field => !field.optional && !submittedValue(answer, field.key))) {
    if (partialStep && partialScope) {
      const answered = step === 'office-address' ? answeredAddressFields(fields, answer) : fields
      const values = Object.fromEntries(answered.map(field => [field.key, submittedValue(answer, field.key)]))
      if (answered.some(field => values[field.key] !== field.value)) {
        await saveProgress({ partial: { ...progress.partial, [partialStep]: { scope_id: partialScope, values } } })
      }
    }
    return { to: exitTo }
  }

  const dayAnswer = () => {
    const selected = submittedValue(answer, 'weekday')
    if (!weekdayChoices.some(choice => choice.value === selected)) throw invalidOfferingAnswer(t('offering_setup_choose_day_of_week'))
    return Number(selected)
  }
  const timeAnswer = (key: 'start' | 'end') => {
    const time = submittedValue(answer, key)
    if (!MINUTE_TIME_PATTERN.test(time)) throw invalidOfferingAnswer(t('offering_setup_choose_time'))
    return time
  }
  const assign = (memberId: string) => configure({ scheduling_mode: 'provider', assigned_member_id: memberId, held_online: format === 'online', ...requestPolicy })

  const saved = (patch: Partial<GuideProgress> = {}) => saveProgress({
    ...patch,
    ...(matchingPartial && partialStep ? { partial: { ...progress.partial, [partialStep]: undefined } } : {}),
  })

  switch (step) {
    case 'name':
    case 'description': {
      const name = requireTrimmedProductString(value, step, PRODUCT_LIMITS[step])
      if (name !== product[step]) await update({ [step]: name })
      break
    }
    case 'meeting':
      if (value !== 'online' && !activeOffices.some(row => row.id === value)) throw invalidOfferingAnswer(t('offering_setup_choose_online_or_office'))
      if (value !== format && product.locations.some(row => row.published)) {
        throw new HTTPError({ statusCode: 409, statusMessage: t('offering_setup_change_published_offices') })
      }
      if (value !== format) {
        const online = value === 'online'
        const placement = { ...target, locationId: online ? null : value, active: true, published: false,
          replaceDraftLocations: { updatedAt: product.updated_at, activeLocationIds: product.locations.filter(row => row.active).map(row => row.location_id) } }
        const [locations, configuration] = await Promise.all([
          prepareProductLocation(db, placement),
          booking ? prepareProductBookingConfig(db, { ...target, actorId, patch: { held_online: online } }) : null,
        ])
        await executeBatch(db, [...locations, ...(configuration?.queries ?? []), draftWrite('first_practice_area_meeting', !booking && online ? { format: value } : null)], { operation: 'Set practice area meeting location' })
          .catch(error => { throw productLocationWriteError(bookingConfigurationWriteError(error), placement) })
      }
      break
    case 'office-address':
      if (!office) throw offeringSetupChanged(t)
      await saveOfferingAddress(context, office.id, { ...answer, revision: locationRevision })
      await saved({ office_address_location_id: office.id })
      break
    case 'attorney': {
      const selected = members.find(member => member.id === value)
      if (!selected) throw invalidOfferingAnswer(t('offering_setup_choose_attorney'))
      if (selected.scheduling?.timezone && selected.scheduling.weekly?.length) {
        await assign(selected.id)
        await saveDraft('first_practice_area_attorney', null)
        await saveDraft('first_practice_area_meeting', null)
      } else {
        await saveDraft('first_practice_area_attorney', { member_id: selected.id })
      }
      break
    }
    case 'profile': {
      if (!attorney) throw offeringSetupChanged(t)
      const name = requireTrimmedProductString(value, 'public name', 100)
      if (!complete.profile || name !== schedule?.public_name) {
        await writeMemberScheduling(memberActor, attorney.id, { public_name: name, public_approved: true, updated_at: schedule?.updated_at ?? null })
      }
      if (progress.profile_member_id !== attorney.id) await saved({ profile_member_id: attorney.id })
      break
    }
    case 'hours': {
      if (!attorney) throw offeringSetupChanged(t)
      const timezone = submittedValue(answer, 'timezone')
      if (!isValidTimezone(timezone)) throw invalidOfferingAnswer(t('offering_setup_choose_time_zone'))
      const window = { weekday: dayAnswer(), start: timeAnswer('start'), end: timeAnswer('end') }
      const weekly = schedule?.weekly?.length ? [window, ...schedule.weekly.slice(1)] : [window]
      await writeMemberScheduling(memberActor, attorney.id, { timezone, weekly, time_off: schedule?.time_off ?? [], updated_at: schedule?.updated_at ?? null })
      await assign(attorney.id)
      await saveDraft('first_practice_area_attorney', null)
      await saveDraft('first_practice_area_meeting', null)
      await saved({ hours_member_id: attorney.id })
      break
    }
    case 'duration': {
      if (!attorney || !complete.hours) throw offeringSetupChanged(t)
      const minutes = Number(value)
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(minutes) || minutes < 1) throw invalidOfferingAnswer(t('offering_setup_enter_duration_minutes'))
      const minuteOfDay = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
      if (!schedule?.weekly?.some(window => minuteOfDay(window.end) - minuteOfDay(window.start) >= minutes)) {
        throw invalidOfferingAnswer(t('offering_setup_duration_fits_working_hours'))
      }
      if (scope === null) {
        if (!booking || booking.assigned_member_id !== attorney.id || !booking.held_online) await assign(attorney.id)
        if (!await hasDraftBookableTime(db, { env, organizationId, productId, locationId: null, durationMinutes: minutes })) {
          throw invalidOfferingAnswer(t('offering_setup_duration_fits_availability'))
        }
      }
      await configure({ duration_minutes: minutes, scheduling_mode: 'provider', assigned_member_id: attorney.id, held_online: format === 'online', ...requestPolicy })
      await saveDraft('first_practice_area_attorney', null)
      await saveDraft('first_practice_area_meeting', null)
      break
    }
    case 'office-times': {
      if (!office || !booking?.duration_minutes) throw offeringSetupChanged(t)
      const weekday = dayAnswer()
      const start = timeAnswer('start')
      const slot = { weekday, start_time: start }
      const retained = officeRules.filter(rule => !officeTime || rule.id !== officeTime.id)
        .filter(rule => rule.weekday !== weekday || rule.start_time !== start)
        .map(rule => ({ weekday: rule.weekday, start_time: rule.start_time }))
      await replaceWeeklySchedule(db, {
        ...target, locationId: office.id, actorId, slots: [...retained, slot], requireBookableTime: { env, slot },
      })
      if (matchingPartial) await saved()
      break
    }
    case 'fee': {
      if (scope === undefined || !attorney || !booking?.duration_minutes) throw offeringSetupChanged(t)
      if (!await hasDraftBookableTime(db, { env, organizationId, productId, locationId: scope })) {
        throw invalidOfferingAnswer(scope === null
          ? t('offering_setup_adjust_online_availability')
          : t('offering_setup_adjust_office_availability'))
      }
      let unitAmount: number
      try { unitAmount = majorAmountToMinor(value, currency) }
      catch (cause) { throw new HTTPError({ statusCode: 400, statusMessage: t('offering_setup_invalid_consultation_fee'), cause }) }
      await configure({ scheduling_mode: 'provider', assigned_member_id: attorney.id, held_online: format === 'online', ...requestPolicy })
      const scoped = price?.location_id === scope ? price : null
      if (scoped?.unit_amount !== unitAmount) await update({ variants: [{ id: variant.id, prices: [{
        ...(scoped ? { id: scoped.id } : { currency, location_id: scope }), unit_amount: unitAmount,
      }] }] })
      break
    }
  }
  await publishBusinessInvalidation(env, organizationId)
  if (exit) return { to: exitTo }
  if (step === 'fee') return offeringDestination(orgSlug, 'service', productId)
  return { to: index < resumeIndex ? stepPath(applicable[index + 1]!) : guide, guide: true }
}
