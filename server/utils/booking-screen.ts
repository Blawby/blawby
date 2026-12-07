import { HTTPError, type H3Event } from 'nitro'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { loadDashboardProduct } from '~/server/utils/dashboard-editor-resources'
import { prepareMemberSchedulingList } from '~/server/domain/member-scheduling'
import { listAvailabilityRules } from '~/server/utils/availability'
import { hasOrganizationEntitlement } from '~/server/utils/billing'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { NOTICE_OPTIONS, noticeSummary } from '~/shared/availability-settings'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { listingScreenEndpoint, locationsScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

const BOOKING_CONCERNS = ['duration', 'seatings', 'capacity', 'notice', 'confirmation', 'assignment', 'payment', 'party', 'guest-terms', 'location'] as const

/** An offering's booking settings: the index and one leaf per concern, saved through the one booking operation. */
export async function readBookingScreen(event: H3Event, slug: string, productId: string, screen: string): Promise<CatalogScreenDocument | null> {
  if (screen !== 'booking' && !screen.startsWith('booking/')) return null
  const concern = screen === 'booking' ? null : screen.slice('booking/'.length)
  const schedule = concern === 'schedule' || concern?.startsWith('schedule/') ? concern.split('/').slice(1) : null
  if (concern !== null && !schedule && !(BOOKING_CONCERNS as readonly string[]).includes(concern)) return null
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const members = prepareMemberSchedulingList({ sql: BATCH_VIEWER.organization }, BATCH_VIEWER)
  const { env, organization, rows } = await readDashboardMemberResources(event, { slug }, members.queries)
  const { product, locations } = await loadDashboardProduct(event, { slug }, null, productId, { editor: true })
  const config = product.booking
  const legal = product.kind === 'service'
  const table = product.kind === 'table'
  if (concern && !config) throw new HTTPError({ statusCode: 404, message: 'Booking settings not found' })
  const copy = getVerticalCopy(legal ? 'service' : 'experience', locale)
  const occurrence = legal ? 'consultation' : 'session'
  const currency = organization.default_currency
  if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
  const digits = currencyFractionDigits(currency)
  const major = (minor: number | null | undefined) => minor === null || minor === undefined ? '' : (minor / 10 ** digits).toFixed(digits)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const index = `${base}/booking`
  const bookingPath = `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}/booking`
  const form = (title: string, fields: CatalogField[], extra: Partial<CatalogScreenDocument> = {}, write?: Record<string, unknown>): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...extra,
    commit: { kind: 'submit_request', path: bookingPath, method: 'PUT', return_to: index, ...(write ? { base: write } : {}) },
  })
  const number = (key: string, label: string, value: number | null | undefined, min: number, extra: Partial<CatalogField> = {}): CatalogField =>
    ({ key, label, kind: 'number', value: value === null || value === undefined ? '' : String(value), min, ...extra })
  const toggle = (key: string, label: string, value: boolean, extra: Partial<CatalogField> = {}): CatalogField => ({ key, label, kind: 'toggle', value: String(value), ...extra })
  const radio = (key: string, label: string, value: string, choices: NonNullable<CatalogField['choices']>, extra: Partial<CatalogField> = {}): CatalogField => ({ key, label, kind: 'radio', value, choices, ...extra })
  const guests = copy.guestsLabelPlural
  const people = legal ? t('clients') : t('guests')
  const memberChoices = members.read(rows).members.map(member => ({ value: member.id, label: member.name }))

  if (schedule) {
    // A table is seated by its location's hours; an online offering is booked in its provider's working hours.
    if (table) throw new HTTPError({ statusCode: 404, message: 'Booking settings not found' })
    const [locationId, dayName] = schedule
    const days = [['monday', 1], ['tuesday', 2], ['wednesday', 3], ['thursday', 4], ['friday', 5], ['saturday', 6], ['sunday', 0]] as const
    const placed = (locations ?? []).filter(place => product.locations.some(binding => binding.location_id === place.id))
    if (!locationId) return { title: legal ? t('weekly_schedule') : product.kind === 'experience' ? t('repeating_times') : t('weekly_schedule'), presentation: dashboardPresentation, fields: [], back_to: index,
      rows: placed.map(place => ({ id: place.id, label: place.title, summary: place.status === 'active' ? place.timezone ?? '' : t('location_inactive'), to: `${index}/schedule?location_id=${encodeURIComponent(place.id)}`,
        ...(place.status === 'active' ? { document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, `booking/schedule/${place.id}`) } } : {}) })) }
    const place = placed.find(entry => entry.id === locationId)
    if (!place || place.status !== 'active') throw new HTTPError({ statusCode: 404, message: 'Schedule location not found' })
    const rules = await listAvailabilityRules(env.DB, product.organization_id, productId, locationId)
    const times = (weekday: number) => rules.filter(rule => rule.weekday === weekday).map(rule => rule.start_time.slice(0, 5))
    if (!dayName) return { title: place.title, presentation: dashboardPresentation, fields: [], back_to: `${index}/schedule`, rows: days.map(([name, weekday]) => ({
      id: name, label: t(name), summary: times(weekday).join(', ') || t(legal ? 'no_consultations' : 'no_sessions'), to: `${index}/schedule/${name}?location_id=${encodeURIComponent(locationId)}`,
      document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, `booking/schedule/${locationId}/${name}`) } })) }
    const day = days.find(([name]) => name === dayName)
    if (!day) throw new HTTPError({ statusCode: 404, message: 'Schedule day not found' })
    return { title: t(day[0]), presentation: dashboardPresentation, rows: [], save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
      fields: [{ key: 'start_times', label: t('add_a_start_time'), kind: 'tags', value: '', values: times(day[1]), optional: true, placeholder: 'HH:MM' }],
      commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}/availability`, method: 'PUT',
        base: { location_id: locationId, weekday: day[1] }, return_to: `${index}/schedule?location_id=${encodeURIComponent(locationId)}` } }
  }
  if (!concern && !config) {
    // Nothing is set up yet: the index is the form that sets it up.
    return form(legal ? t('consultation_calendar') : t('booking_calendar'), [
      radio('assigned_member_id', copy.assigneeLabel, '', memberChoices),
      ...(legal ? [] : [radio('scheduling_mode', t('book_the_value_1_s_working_hours', { value_1: copy.assigneeNoun }), 'business', [
        { value: 'business', label: t('off_ca7981') }, { value: 'provider', label: t('on') }])]),
      ...(table ? [number('duration_minutes', t('table_held_for_minutes'), null, 1), number('seating_interval_minutes', t('a_seating_every_minutes'), null, 5, { max: 1440 })] : []),
    ], { lead: t('set_up_times_for_value_1_to_book_removing_the_calendar_deletes', { value_1: guests }) }, legal ? { scheduling_mode: 'provider' } : undefined)
  }
  if (concern === 'duration') return form(t('duration'), [number('duration_minutes', t('duration_in_minutes'), config!.duration_minutes, 1)], { lead: t('how_long_does_each_value_1_last_existing_appointments_keep_their_saved', { value_1: occurrence }) })
  if (concern === 'seatings') return form(t('seatings'), [number('duration_minutes', t('table_held_for_minutes'), config!.duration_minutes, 1), number('seating_interval_minutes', t('a_seating_every_minutes'), config!.seating_interval_minutes, 5, { max: 1440 })])
  if (concern === 'capacity') {
    const capacity = config!.default_capacity
    return form(legal ? t('client_limit') : t('guest_limit'), [
      radio('capacity_choice', '', capacity === null ? 'unlimited' : capacity === 1 ? 'one' : capacity === 0 ? 'closed' : 'group', [
        { value: 'one', label: t('one_value_1', { value_1: copy.guestLabel }), body: { default_capacity: 1 } },
        { value: 'group', label: t('a_group_of_value_1', { value_1: guests }), body: {} },
        { value: 'unlimited', label: t('no_value_1_limit', { value_1: guests }), body: { default_capacity: null } },
        { value: 'closed', label: t('closed_to_new_value_1', { value_1: guests }), body: { default_capacity: 0 } },
      ]),
      number('default_capacity', t('maximum_value_1_per_value_2', { value_1: guests, value_2: occurrence }), capacity !== null && capacity > 1 ? capacity : null, 2, { visible_when: [{ field: 'capacity_choice', values: ['group'] }] }),
    ])
  }
  if (concern === 'notice') {
    const saved = config!.advance_notice_minutes ?? 0
    const choices: NonNullable<CatalogField['choices']> = NOTICE_OPTIONS.map(option => ({ value: String(option.value), label: option.label, ...('description' in option ? { description: option.description } : {}), body: { advance_notice_minutes: option.value } }))
    if (!NOTICE_OPTIONS.some(option => option.value === saved)) choices.push({ value: String(saved), label: noticeSummary(saved), body: { advance_notice_minutes: saved } })
    return form(t('advance_notice'), [radio('notice_choice', '', String(saved), choices)], { lead: t('how_much_notice_do_you_need_before_a_value_1_value_2', { value_1: occurrence, value_2: people }) })
  }
  if (concern === 'confirmation') return form(t('confirmation'), [radio('confirmation_mode', '', config!.confirmation_mode, [
    { value: 'instant', label: t('confirm_automatically') }, { value: 'review', label: t('review_each_request') }])])
  if (concern === 'assignment') return form(copy.assigneeLabel, [
    radio('assigned_member_id', copy.assigneeLabel, config!.assigned_member_id ?? '', memberChoices),
    ...(legal ? [] : [radio('scheduling_mode', t('book_the_value_1_s_working_hours', { value_1: copy.assigneeNoun }), config!.scheduling_mode, [
      { value: 'business', label: t('off_ca7981') }, { value: 'provider', label: t('on') }])]),
  ])
  if (concern === 'party') return form(t('party_size'), [
    number('party_size_min', t('fewest_value_1', { value_1: guests }), config!.party_size_min, 1, { optional: true }),
    number('party_size_max', t('most_value_1', { value_1: guests }), config!.party_size_max, 1, { optional: true })], { lead: t('the_smallest_and_largest_party_one_booking_takes_larger_parties_are_asked') })
  if (concern === 'guest-terms') return form(legal ? t('client_requirements') : t('guest_requirements'), [
    number('minimum_guest_age', t('minimum_age'), config!.minimum_guest_age, 0, { optional: true, hint: t('leave_empty_for_all_ages') }),
    toggle('accessibility_contact_required', t('ask_value_1_who_need_access_support_to_contact_you_first', { value_1: guests }), config!.accessibility_contact_required),
    { key: 'deposit_minor', label: `${legal ? t('retainer_in_trust') : t('refundable_deposit')} (${currency})`, kind: 'money', value: major(config!.deposit_minor), optional: true, minor_digits: digits, hint: t('each_new_booking_asks_for_it_leave_empty_for_none') },
  ], { lead: t('shown_to_value_1_before_they_book_and_kept_with_each_booking', { value_1: guests }) })
  if (concern === 'location') return form(t('meeting_format'), [toggle('held_online', t('held_online'), config!.held_online, { disabled: config!.scheduling_mode !== 'provider' && !config!.held_online })])
  if (concern === 'payment') {
    const entitled = await hasOrganizationEntitlement(env, organization.id, 'payments')
    const shown = [{ field: 'online_payment_required', values: ['true'] }]
    const deposit = [{ field: 'upfront', values: ['deposit'] }]
    const basis = (key: string, label: string) => radio(key, label, '', [
      { value: 'per_guest', label: t('per_value_1', { value_1: copy.guestLabel }) }, { value: 'per_booking', label: t('once_per_booking') }])
    return form(t('payment'), [
      toggle('online_payment_required', t(legal ? 'use_a_consultation_calendar' : 'use_a_booking_calendar'), config!.online_payment_required, { disabled: !entitled && !config!.online_payment_required }),
      { ...basis('payment_basis', t('the_price_is_paid')), value: config!.payment_basis, visible_when: shown },
      radio('upfront', t('what_value_1_pay_when_they_book', { value_1: people.toLowerCase() }), config!.prepayment_minor === null ? 'full' : 'deposit', [
        { value: 'full', label: t('the_full_price'), body: { prepayment_minor: null, prepayment_basis: null, prepayment_refundable: null } },
        { value: 'deposit', label: t('a_deposit'), description: t('the_rest_is_paid_to_you_at_the_value_1', { value_1: occurrence }), body: {} }], { visible_when: shown }),
      { key: 'prepayment_minor', label: t('deposit_value_1', { value_1: currency }), kind: 'money', value: major(config!.prepayment_minor), minor_digits: digits, visible_when: [...shown, ...deposit] },
      { ...basis('prepayment_basis', t('the_deposit_is_paid')), value: config!.prepayment_basis ?? 'per_booking', visible_when: [...shown, ...deposit] },
      radio('prepayment_refundability', t('non_refundable_deposit'), config!.prepayment_refundable ? 'refundable' : 'non_refundable', [
        { value: 'refundable', label: t('refundable_deposit'), body: { prepayment_refundable: true } },
        { value: 'non_refundable', label: t('non_refundable_deposit'), body: { prepayment_refundable: false } }], { visible_when: [...shown, ...deposit] }),
      number('payment_min_party_size', t('only_for_parties_of_at_least'), config!.payment_min_party_size, 1, { optional: true, hint: t('leave_empty_to_take_payment_from_every_party') }),
    ])
  }

  // The index: one row per concern, each opening its own leaf.
  const row = (id: string, label: string, summary: string): CatalogRow =>
    ({ id, label, summary, to: `${index}/${id}`, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, `booking/${id}`) } })
  const items: CatalogRow[] = []
  if (config) {
    const money = (minor: number) => formatMinorAmount(minor, currency)
    items.push(
      table ? row('seatings', t('seatings'), `${config.duration_minutes} · ${config.seating_interval_minutes}`) : row('duration', t('duration'), config.duration_minutes ? String(config.duration_minutes) : t('not_set')),
      row('capacity', legal ? t('client_limit') : t('guest_limit'), config.default_capacity === null ? t('no_value_1_limit', { value_1: guests }) : config.default_capacity === 1 ? t('one_value_1', { value_1: copy.guestLabel })
        : config.default_capacity === 0 ? t('closed_to_new_value_1', { value_1: guests }) : t('a_group_of_value_1', { value_1: guests }) + ` · ${config.default_capacity}`),
      row('party', t('party_size'), config.party_size_min === null && config.party_size_max === null ? t('not_set') : `${config.party_size_min ?? 1}–${config.party_size_max ?? '∞'}`),
      row('guest-terms', legal ? t('client_requirements') : t('guest_requirements'), [config.minimum_guest_age ? `${config.minimum_guest_age}+` : null, config.deposit_minor ? money(config.deposit_minor) : null].filter(Boolean).join(' · ') || t('not_set')),
      ...(product.kind === 'experience' || legal ? [row('location', t('meeting_format'), config.held_online ? t('held_online') : t('not_set'))] : []),
      row('assignment', copy.assigneeLabel, config.assigned_member_id ? memberChoices.find(choice => choice.value === config.assigned_member_id)?.label ?? '' : t('not_set')),
      row('confirmation', t('confirmation'), config.confirmation_mode === 'instant' ? t('confirm_automatically') : t('review_each_request')),
      row('notice', t('advance_notice'), noticeSummary(config.advance_notice_minutes)),
      row('payment', t('payment'), config.online_payment_required ? config.prepayment_minor !== null ? money(config.prepayment_minor) : t('the_full_price') : t('off_ca7981')),
    )
    const hostBooked = product.kind === 'experience' || legal ? config.scheduling_mode === 'provider' : config.held_online
    if (hostBooked) items.push({ id: 'hours', label: t('bookable_times'), summary: t('the_value_1_s_working_hours', { value_1: copy.assigneeNoun }), to: config.assigned_member_id ? `/dashboard/${encodeURIComponent(slug)}/team/${encodeURIComponent(config.assigned_member_id)}/hours` : `/dashboard/${encodeURIComponent(slug)}/team` })
    // A table is seated by its locations' opening hours, and its reservations are the calendar's list there.
    if (table) {
      const org = encodeURIComponent(slug)
      const placed = (locations ?? []).filter(place => product.locations.some(binding => binding.location_id === place.id))
      items.push({ id: 'reservations', label: t('view_reservations'), summary: '',
        to: `/dashboard/${org}/calendar?${new URLSearchParams({ view: 'list', ...(placed.length === 1 ? { location_id: placed[0]!.id } : {}) })}` },
      ...placed.map(place => ({ id: `hours-${place.id}`, label: t('value_1_opening_hours', { value_1: place.title }), summary: '',
        to: `/dashboard/${org}/locations/${encodeURIComponent(place.slug)}/hours`,
        document: { kind: 'catalog_screen' as const, endpoint: locationsScreenEndpoint(slug, 'hours', { location_slug: place.slug }) } })))
    }
    if (!table && (!config.held_online || product.kind === 'experience')) {
      if (product.kind !== 'experience') items.push({ ...row('schedule', t('weekly_schedule'), ''), to: `${index}/schedule`, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, 'booking/schedule') } })
      items.push({ id: 'availability', label: t('availability'), summary: t('add_or_change_value_1_times_in_calendar', { value_1: legal ? t('consultation') : t('bookable') }), to: `/dashboard/${encodeURIComponent(slug)}/calendar?product_id=${encodeURIComponent(productId)}` })
    }
  }
  if (config) items.push({ id: 'remove', label: legal ? t('consultation_calendar') : t('booking_calendar'), summary: '', value: t('remove'),
    action: { kind: 'request', label: t('remove'), requests: [{ path: bookingPath, method: 'DELETE' }],
      confirm: { title: legal ? t('consultation_calendar') : t('booking_calendar'), detail: t('set_up_times_for_value_1_to_book_removing_the_calendar_deletes', { value_1: guests }), confirm_label: t('remove'), cancel_label: t('cancel') } } })
  return { title: t('booking'), presentation: dashboardPresentation, fields: [], back_to: base, rows: items }
}
