import { HTTPError } from 'nitro'
import type { OfferingSetupAnswer, OfferingSetupResponse } from '~/shared/offering-setup'
import { majorAmountToMinor, minorAmountToMajor, selectPrice } from '~/shared/prices'
import { execute } from '~/server/db'
import { createSession, setProductBookingConfig } from '~/server/utils/availability'
import { firstExperienceSetupPath } from '~/server/utils/dashboard-links'
import { createLocation, type LocationRecord } from '~/server/utils/location-management'
import { setSingleMediaPlacement } from '~/server/utils/media-placement'
import { parseOnboardingDraftPayload, type OnboardingDraftPayload } from '~/server/utils/onboarding-drafts'
import { creationRequestHash } from '~/server/utils/organization-events'
import { offeringAddressFields, offeringHasStreetAddress, saveOfferingAddress } from '~/server/utils/offering-address'
import {
  createProduct,
  setProductLocation, updateProduct,
} from '~/server/utils/product-management'
import { PRODUCT_LIMITS, requireTrimmedProductString } from '~/server/utils/product-validation'
import { purgePublicResourceCacheNow } from '~/server/utils/public-resource-cache'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import {
  currencySymbol, invalidOfferingAnswer, offeringDestination, offeringField, offeringScreen, offeringSetupChanged,
  offeringTimezone, offeringToday, submittedValue, type OfferingSetupContext,
} from '~/server/utils/offering-setup'
import { formatPostalAddress } from '~/utils/postal-address'
import { isValidCalendarDate, isValidTimezone, localDateAt, localDateTimeToInstant, MINUTE_TIME_PATTERN } from '~/utils/timezone'

const stages = ['title', 'location', 'venue', 'venue-address', 'venue-street', 'venue-directions', 'host', 'duration', 'capacity', 'photo', 'description', 'price', 'session'] as const
type Step = typeof stages[number]
type ExperienceProgressField = 'first_experience_venue_address' | 'first_experience_partial'
const productKey = 'first-experience-setup'
const sessionKey = (productId: string) => `first-experience-setup:${productId}`
const addVenue = 'new'
const editVenuePrefix = 'edit:'

function loadSetup(context: OfferingSetupContext) {
  const { read } = context
  const creation = read.creation(productKey)
  const existing = creation.productId ? [] : read.products.slice(0, 2)
  const product = creation.productId ? read.product(creation.productId) : null
  const { currency, locations: workspaceLocations, members, draft, photos: placements } = read
  const complete = Boolean(product && (product.publications.some(row => row.published) || read.sessions.has(product.id)))
  const payload = draft ? parseOnboardingDraftPayload(draft.payload_json) : null
  const photo = product ? placements?.get(product.id)?.[0] : undefined
  const locations = workspaceLocations.filter(location => isValidTimezone(location.timezone))
  const variant = product?.variants[0]
  const price = variant ? selectPrice(variant.prices, { currency, location_id: null }) : null
  const placedAt = product?.locations.filter(placement => placement.active && locations.some(location => location.id === placement.location_id)) ?? []
  const location = placedAt.length === 1 ? locations.find(entry => entry.id === placedAt[0]!.location_id) : undefined
  const booking = product?.booking
  const assignedHost = members.find(member => member.id === booking?.assigned_member_id)
  const host = assignedHost ?? (members.length === 1 ? members[0] : undefined)
  const meetingPoint = typeof product?.details.meeting_point === 'string' ? product.details.meeting_point : ''
  const hasStreet = offeringHasStreetAddress(location?.address ?? null)
  const storedAddress = payload?.first_experience_venue_address
  const venueAddress = storedAddress?.product_id === product?.id && storedAddress?.location_id === location?.id ? storedAddress : undefined
  const savedAddress = venueAddress?.partial && location
    ? read.fullLocations.get(location.id) ?? null : null
  const partialAddress = savedAddress && savedAddress.updated_at === venueAddress?.partial?.location_revision ? venueAddress?.partial : undefined
  const pendingMeetingStep = venueAddress?.pending_method === 'street' ? 'venue-street'
    : venueAddress?.pending_method === 'directions' ? 'venue-directions' : undefined
  const completedStreet = hasStreet && venueAddress && !venueAddress.partial
  const meetingStep = pendingMeetingStep ?? (partialAddress || completedStreet ? 'venue-street' : meetingPoint ? 'venue-directions' : undefined)
  const storedPartial = payload?.first_experience_partial
  const partial = storedPartial?.product_id === product?.id ? storedPartial : undefined
  const partialVenue = partial?.venue?.previous_location_id === (location?.id ?? null) ? partial.venue : undefined
  const partialSession = partial?.session?.location_id === location?.id ? partial?.session : undefined
  const needsHost = !host || Boolean(booking && !assignedHost)
  const resume: Step = !product ? 'title'
    : partialVenue ? 'venue'
      : !location ? locations.length ? 'location' : 'venue'
        : pendingMeetingStep ?? (partialAddress ? 'venue-street'
          : !hasStreet && !meetingPoint ? 'venue-address'
            : needsHost ? 'host'
              : !booking?.duration_minutes ? 'duration'
                : !booking.default_capacity ? 'capacity'
                  : !photo && payload?.first_experience_photo_skipped !== product.id ? 'photo'
                    : !product.description.trim() ? 'description'
                      : price?.type !== 'one_time' ? 'price' : 'session')
  return { product, existing, complete, creationKey: creation.key, currency, price, variant, locations, location, members, host, booking, resume, draft, payload, photo, meetingPoint, hasStreet, needsHost, storedAddress, savedAddress, partialAddress, meetingStep, partial, partialVenue, partialSession }
}

function positiveInteger(value: string, message: string) {
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) throw invalidOfferingAnswer(message)
  return number
}

export async function firstExperienceSetup(context: OfferingSetupContext, requested: string | undefined, answer: OfferingSetupAnswer | null): Promise<OfferingSetupResponse> {
  const { db, env, organizationId, orgSlug, actorId, principal, t } = context
  const state = loadSetup(context)
  const { product, resume, booking, location, host, locations, members, photo, currency, price, variant, meetingPoint, hasStreet, needsHost, storedAddress, savedAddress, partialAddress, meetingStep, partial, partialVenue, partialSession } = state
  const exitTo = context.exitTo ?? offeringToday(orgSlug)
  if (product && state.complete) return answer?.action === 'exit' ? { to: exitTo } : offeringDestination(orgSlug, 'experience', product.id)
  if (state.existing[0]) return answer?.action === 'exit' ? { to: exitTo } : offeringDestination(orgSlug, 'experience', state.existing[0].id)

  const venueStep = requested === 'venue-street' || requested === 'venue-directions' ? requested : meetingStep
  const steps = stages.filter(step => {
    if (step === 'location') return locations.length > 0
    if (step === 'venue') return locations.length === 0 || resume === 'venue' || requested === 'venue'
    if (step === 'venue-address') return !hasStreet || Boolean(venueStep) || requested === step
    if (step === 'venue-street' || step === 'venue-directions') return venueStep === step
    if (step === 'host') return members.length !== 1 || needsHost
    return true
  })
  const addressStep = resume === 'venue-street' || resume === 'venue-directions'
  const resumeIndex = steps.indexOf(addressStep && venueStep !== resume ? 'venue-address' : resume)
  const requestedIndex = steps.findIndex(step => step === requested)
  const withinVenueChoice = (requested === 'venue-street' || requested === 'venue-directions') && (resume === 'venue-address' || addressStep)
  const index = requestedIndex >= 0 && (requestedIndex <= resumeIndex || requested === 'venue' && resume === 'location' || withinVenueChoice)
    ? requestedIndex : resumeIndex
  const step = steps[index]!
  const stepPath = (next?: Step) => firstExperienceSetupPath(orgSlug, next)
  const addressLocation = step === 'venue-street' && location ? savedAddress ?? context.read.fullLocations.get(location.id) ?? null : null
  const addressRevision = addressLocation?.updated_at
  const revision = JSON.stringify([
    product?.id, product?.updated_at, location?.id, addressRevision, booking?.assigned_member_id,
    booking?.duration_minutes, booking?.default_capacity, photo?.asset_id,
    ...(step === 'location' ? [locations.map(row => row.id)] : []),
    ...(step === 'host' ? [members.map(row => row.id)] : []),
    ...(step === 'venue-address' || step === 'venue-street' || step === 'venue-directions' ? [storedAddress] : []),
    ...(step === 'location' || step === 'venue' ? [partialVenue] : []),
    ...(step === 'session' ? [partialSession] : []),
  ])
  const scheduleDate = location && isValidTimezone(location.timezone) ? localDateAt(new Date(), location.timezone) : undefined
  const details = state.payload?.source.details
  const questions = {
    title: { title: t('offering_setup_experience_title_prompt'), fields: [
      offeringField('title', t('offering_setup_experience_title'), 'text', product?.name, { max_length: PRODUCT_LIMITS.name }),
    ] },
    location: { title: t('offering_setup_experience_location_prompt'), fields: [
      offeringField('location', t('offering_setup_venue'), 'choice', location?.id ?? (locations.length === 1 ? locations[0]?.id : ''), { choices: [
        ...locations.flatMap(row => {
          const address = offeringHasStreetAddress(row.address) ? formatPostalAddress(row.address) : ''
          return [
            { value: row.id, label: row.title, ...(address ? { detail: address } : {}) },
            ...(address && row.id === (location?.id ?? (locations.length === 1 ? locations[0]?.id : undefined))
              ? [{ value: `${editVenuePrefix}${row.id}`, label: t('offering_setup_edit_venue_address', { venue: row.title }) }]
              : []),
          ]
        }),
        { value: addVenue, label: t('offering_setup_add_venue') },
      ] }),
    ] },
    venue: { title: t('offering_setup_experience_location_prompt'), fields: [
      offeringField('title', t('offering_setup_venue_name'), 'text', partialVenue?.title, { max_length: PRODUCT_LIMITS.name }),
      offeringTimezone(t, partialVenue?.timezone ?? details?.timezone ?? ''),
    ] },
    'venue-address': { title: t('offering_setup_experience_venue_details_prompt'), fields: [
      offeringField('venue-address', t('offering_setup_meeting_details'), 'choice', meetingStep === 'venue-directions' ? 'directions' : meetingStep === 'venue-street' || hasStreet ? 'street' : '', { choices: [
        { value: 'street', label: t('offering_setup_enter_venue_street') },
        { value: 'directions', label: t('offering_setup_give_meeting_directions') },
      ] }),
    ] },
    'venue-street': { title: t('offering_setup_experience_address_prompt'), fields: offeringAddressFields(context, addressLocation?.address ?? null, {
      country: addressLocation?.slug === 'main' ? details?.country : undefined,
    }) },
    'venue-directions': { title: t('offering_setup_experience_meeting_point_prompt'), fields: [
      offeringField('meeting_point', t('offering_setup_meeting_directions'), 'textarea', meetingPoint, { max_length: PRODUCT_LIMITS.description }),
    ] },
    host: { title: t('offering_setup_experience_host_prompt'), fields: [
      offeringField('host', t('offering_setup_host'), 'choice', host?.id, { choices: members.map(row => ({ value: row.id, label: row.name })) }),
    ] },
    duration: { title: t('offering_setup_experience_duration_prompt'), fields: [
      offeringField('duration', t('duration_in_minutes'), 'number', booking?.duration_minutes?.toString(), { min: 1 }),
    ] },
    capacity: { title: t('offering_setup_experience_capacity_prompt'), fields: [
      offeringField('capacity', t('offering_setup_places_per_session'), 'number', booking?.default_capacity?.toString(), { min: 1 }),
    ] },
    photo: { title: t('offering_setup_experience_photo_prompt'), fields: [
      offeringField('photo', t('offering_setup_experience_photo'), 'photo', photo?.asset_id, { optional: true, display_url: mediaStillUrl(photo) ?? undefined }),
    ] },
    description: { title: t('offering_setup_experience_description_prompt'), fields: [
      offeringField('description', t('description'), 'textarea', product?.description, { max_length: PRODUCT_LIMITS.description }),
    ] },
    price: { title: t('offering_setup_experience_price_prompt'), detail: t('offering_setup_free_experience_price'), fields: [
      offeringField('price', t('offering_setup_price_per_guest'), 'money', price ? minorAmountToMajor(price.unit_amount, currency) : '', { symbol: currencySymbol(currency), min: 0 }),
    ] },
    session: { title: t('offering_setup_experience_first_session_prompt'), detail: location && host ? `${location.title} · ${host.name} · ${location.timezone}` : undefined, fields: [
      offeringField('date', t('date'), 'date', partialSession?.date, { min_date: scheduleDate }),
      offeringField('time', t('start_time'), 'time', partialSession?.time),
    ] },
  }
  const question = questions[step]
  const fields = step === 'venue-street' && partialAddress
    ? question.fields.map(field => ({ ...field, value: partialAddress.values[field.key] ?? field.value }))
    : question.fields
  if (!answer) return offeringScreen(t, {
    id: step, ...question, fields, index, total: steps.length, backTo: index ? stepPath(steps[index - 1]) : exitTo, exitTo, revision,
  })
  if (answer.step !== step || answer.revision !== revision) throw offeringSetupChanged(t)
  const exit = answer.action === 'exit'
  async function saveProgress<Field extends ExperienceProgressField>(field: Field, value: OnboardingDraftPayload[Field] | null) {
    if (!state.draft) throw offeringSetupChanged(t)
    const path = `$.${field}`
    const serialized = value ? JSON.stringify(value) : null
    const previous = state.payload?.[field]
    const result = await execute(db, `UPDATE onboarding_drafts
      SET payload_json = CASE WHEN ? IS NULL THEN json_remove(payload_json, ?)
        ELSE json_set(payload_json, ?, json(?)) END
      WHERE id = ? AND organization_id = ? AND status = 'committed'
        AND json_extract(payload_json, ?) IS ?`,
    [serialized, path, path, serialized, state.draft.id, organizationId, path, previous ? JSON.stringify(previous) : null])
    if (result.meta.changes !== 1) throw offeringSetupChanged(t)
  }
  if (exit && fields.some(field => !field.optional && !submittedValue(answer, field.key))) {
    const values = Object.fromEntries(fields.map(field => [field.key, submittedValue(answer, field.key)]))
    if (product) {
      const changed = fields.some(field => values[field.key] !== field.value)
      if (step === 'venue-street' && location && addressRevision && (changed || !partialAddress)) {
        await saveProgress('first_experience_venue_address', { product_id: product.id, location_id: location.id, partial: { location_revision: addressRevision, values } })
      } else if (step === 'venue-directions' && location && meetingStep !== 'venue-directions') {
        await saveProgress('first_experience_venue_address', { product_id: product.id, location_id: location.id, pending_method: 'directions' })
      } else if (step === 'venue' && (changed || !partialVenue)) {
        await saveProgress('first_experience_partial', { ...partial, product_id: product.id,
          venue: { previous_location_id: location?.id ?? null, title: values.title!, timezone: values.timezone! } })
      } else if (step === 'session' && location && changed) {
        await saveProgress('first_experience_partial', { ...partial, product_id: product.id,
          session: { location_id: location.id, date: values.date!, time: values.time! } })
      }
    }
    return { to: exitTo }
  }

  const actor = { actorId }
  const value = submittedValue(answer, step)
  if (!product) {
    const name = requireTrimmedProductString(value, 'title', PRODUCT_LIMITS.name)
    await createProduct(db, { env, organizationId, actor, product: { kind: 'experience', name }, publication: { published: false }, idempotencyKey: state.creationKey })
  } else {
    const target = { env, organizationId, productId: product.id }
    switch (step) {
      case 'title':
      case 'description': {
        const field = step === 'title' ? 'name' : 'description'
        const saved = requireTrimmedProductString(value, field, PRODUCT_LIMITS[field])
        if (product[field] !== saved) await updateProduct(db, { ...target, actor, patch: { [field]: saved, updated_at: product.updated_at } })
        break
      }
      case 'price': {
        let amount: number
        try { amount = majorAmountToMinor(value, currency) }
        catch (cause) { throw new HTTPError({ statusCode: 400, statusMessage: t('enter_a_valid_price'), cause }) }
        if (!variant) throw new Error('The saved experience has no ticket variant')
        if (price?.unit_amount !== amount) await updateProduct(db, { ...target, actor, patch: { updated_at: product.updated_at, variants: [{
          id: variant.id, prices: [{ ...(price ? { id: price.id } : {}), unit_amount: amount, currency, location_id: null }],
        }] } })
        break
      }
      case 'photo': {
        if (exit && !value && !photo) return { to: exitTo }
        if (value !== (photo?.asset_id ?? '')) {
          await setSingleMediaPlacement(db, { organizationId, env, principal, placement: { owner_type: 'product', owner_id: product.id, slot: 'image' }, assetId: value || null, imageOnly: true })
        }
        if (!value && state.payload?.first_experience_photo_skipped !== product.id) {
          if (!state.draft) throw new Error('The experience onboarding draft was not found')
          const saved = await execute(db, "UPDATE onboarding_drafts SET payload_json = json_set(payload_json, '$.first_experience_photo_skipped', ?) WHERE id = ? AND organization_id = ? AND status = 'committed'", [product.id, state.draft.id, organizationId])
          if (saved.meta.changes !== 1) throw offeringSetupChanged(t)
        }
        break
      }
      case 'location':
      case 'venue': {
        if (step === 'location' && value === addVenue) {
          if (exit && !partialVenue) await saveProgress('first_experience_partial', { ...partial, product_id: product.id,
            venue: { previous_location_id: location?.id ?? null, title: '', timezone: details?.timezone ?? '' } })
          return exit ? { to: exitTo } : { to: stepPath('venue'), guide: true }
        }
        const editAddress = step === 'location' && value.startsWith(editVenuePrefix)
        let id = locations.find(row => row.id === (editAddress ? value.slice(editVenuePrefix.length) : value))?.id
        if (step === 'venue') {
          const title = requireTrimmedProductString(submittedValue(answer, 'title'), 'venue name', PRODUCT_LIMITS.name)
          const timezone = submittedValue(answer, 'timezone')
          if (!isValidTimezone(timezone)) throw invalidOfferingAnswer(t('offering_setup_choose_time_zone'))
          const key = await creationRequestHash({ title, timezone })
          const result = await createLocation(env, env.DB, organizationId, { title, timezone }, actorId, { idempotencyKey: `first-experience-venue:${product.id}:${key}` })
          if (result.status !== 201 || !('location' in result.data)) {
            const message = 'error' in result.data && typeof result.data.error === 'string' ? result.data.error : 'Could not save the venue'
            throw new HTTPError({ statusCode: result.status, statusMessage: message, data: result.data })
          }
          id = (result.data.location as LocationRecord).id
        }
        if (!id) throw invalidOfferingAnswer(t('offering_setup_choose_venue'))
        if (location?.id !== id) {
          await setProductLocation(db, {
            ...target, locationId: id, active: true, published: false, actor,
            replaceDraftLocations: { updatedAt: product.updated_at, activeLocationIds: product.locations.filter(row => row.active).map(row => row.location_id) },
          })
        }
        if (editAddress && exit) await saveProgress('first_experience_venue_address', { product_id: product.id, location_id: id, pending_method: 'street' })
        else if (location?.id !== id && storedAddress) await saveProgress('first_experience_venue_address', null)
        if (partial && (partial.venue || location?.id !== id && partial.session)) {
          const session = location?.id === id ? partial.session : undefined
          await saveProgress('first_experience_partial', session ? { product_id: product.id, session } : null)
        }
        await purgePublicResourceCacheNow(env, organizationId)
        return exit ? { to: exitTo } : { to: stepPath(editAddress ? 'venue-street' : undefined), guide: true }
      }
      case 'venue-address': {
        if (value !== 'street' && value !== 'directions') throw invalidOfferingAnswer(t('offering_setup_choose_venue_directions'))
        if (!location) throw offeringSetupChanged(t)
        if (exit && value !== questions['venue-address'].fields[0]?.value) {
          await saveProgress('first_experience_venue_address', { product_id: product.id, location_id: location.id, pending_method: value })
        }
        return exit ? { to: exitTo } : { to: stepPath(value === 'street' ? 'venue-street' : 'venue-directions'), guide: true }
      }
      case 'venue-street': {
        if (!location || !addressLocation) throw offeringSetupChanged(t)
        if (!offeringHasStreetAddress(addressLocation.address)
          || questions['venue-street'].fields.some(field => submittedValue(answer, field.key) !== field.value)) {
          await saveOfferingAddress(context, location.id, { ...answer, revision: addressRevision })
        }
        if (meetingStep !== 'venue-street' || partialAddress || storedAddress?.pending_method) {
          await saveProgress('first_experience_venue_address', { product_id: product.id, location_id: location.id })
        }
        return exit ? { to: exitTo } : { to: stepPath(), guide: true }
      }
      case 'venue-directions': {
        if (!location) throw offeringSetupChanged(t)
        const directions = requireTrimmedProductString(submittedValue(answer, 'meeting_point'), 'meeting directions', PRODUCT_LIMITS.description)
        if (directions !== meetingPoint) await updateProduct(db, { ...target, actor, patch: { details_mode: 'merge', details: { meeting_point: directions }, updated_at: product.updated_at } })
        if (storedAddress) await saveProgress('first_experience_venue_address', null)
        return exit ? { to: exitTo } : { to: stepPath(), guide: true }
      }
      case 'host':
      case 'duration':
      case 'capacity': {
        const patch = step === 'host' ? { assigned_member_id: value }
          : step === 'duration' ? { duration_minutes: positiveInteger(value, t('offering_setup_positive_integer', { label: t('duration') })), ...(!booking && host ? { assigned_member_id: host.id } : {}) }
            : { default_capacity: positiveInteger(value, t('offering_setup_positive_integer', { label: t('offering_setup_places_per_session') })) }
        await setProductBookingConfig(db, { ...target, actorId, patch })
        await purgePublicResourceCacheNow(env, organizationId)
        break
      }
      case 'session': {
        const date = submittedValue(answer, 'date')
        const time = submittedValue(answer, 'time')
        const duration = booking?.duration_minutes
        const capacity = booking?.default_capacity
        if (!location || !isValidTimezone(location.timezone) || !duration || !capacity) throw new Error('The first session is missing its saved venue, duration or capacity')
        if (!isValidCalendarDate(date) || !MINUTE_TIME_PATTERN.test(time)) throw invalidOfferingAnswer(t('offering_setup_choose_date_and_time'))
        let start: Date
        try { start = localDateTimeToInstant(date, time, location.timezone) }
        catch (cause) { throw new HTTPError({ statusCode: 400, statusMessage: t('offering_setup_choose_unambiguous_start_time'), cause }) }
        if (start.getTime() <= Date.now()) throw invalidOfferingAnswer(t('offering_setup_choose_future_start_time'))
        const end = new Date(start.getTime() + duration * 60_000)
        if (!Number.isFinite(end.getTime())) throw invalidOfferingAnswer(t('offering_setup_choose_shorter_duration'))
        await createSession(db, { ...target, locationId: location.id, actorId, startsAt: start.toISOString(), endsAt: end.toISOString(), capacity, idempotencyKey: sessionKey(product.id) })
        return exit ? { to: exitTo } : offeringDestination(orgSlug, 'experience', product.id)
      }
    }
  }
  if (exit) return { to: exitTo }
  return { to: index < resumeIndex ? stepPath(steps[index + 1]) : stepPath(), guide: true }
}
