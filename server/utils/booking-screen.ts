import { lodgingBookingChoices } from '~/shared/lodging-booking'
import { HTTPError, type H3Event } from 'nitro'
import { BATCH_VIEWER, roleAllows } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { editorProductPane } from '~/server/utils/dashboard-editor-resources'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { prepareMemberSchedulingList } from '~/server/domain/member-scheduling'
import { availabilityRulesQuery, type ProductAvailabilityRule } from '~/server/utils/availability'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { getVerticalCopy, normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'
import { timezoneLabel } from '~/utils/timezone'
import { noticeOptions, noticeSummary } from '~/shared/availability-settings'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { offerCard, offers } from '~/shared/offers'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { listingScreenEndpoint } from '~/shared/catalog-routes'

const BOOKING_CONCERNS = ['duration', 'seatings', 'capacity', 'notice', 'confirmation', 'assignment', 'payment', 'party', 'guest-terms', 'location'] as const
/** Who books and runs the offering is the catalog's to decide: a role that edits only its assigned offerings has no such leaves. */
const CATALOG_CONCERNS = ['assignment', 'location']
const WEEKDAYS = [['monday', 1], ['tuesday', 2], ['wednesday', 3], ['thursday', 4], ['friday', 5], ['saturday', 6], ['sunday', 0]] as const

/** An offering's booking settings: the index and one leaf per concern, saved through the one booking operation. `locationId` scopes the index to one of its locations, or `online`. */
export function bookingScreenPane(event: H3Event, slug: string, productId: string, screen: string, locationId: string | null = null): MemberPane<CatalogScreenDocument> | null {
  if (screen !== 'booking' && !screen.startsWith('booking/')) return null
  const concern = screen === 'booking' ? null : screen.slice('booking/'.length)
  const schedule = concern === 'schedule' || concern?.startsWith('schedule/') ? concern.split('/').slice(1) : null
  if (concern !== null && !schedule && !(BOOKING_CONCERNS as readonly string[]).includes(concern)) return null
  const place = concern === null && locationId !== 'online' ? locationId : schedule?.[0] && schedule[0] !== 'online' ? schedule[0] : null
  const members = prepareMemberSchedulingList({ sql: BATCH_VIEWER.organization }, BATCH_VIEWER)
  const rules = place ? availabilityRulesQuery({ sql: 'editor_product.organization_id' }, productId, place) : null
  const plan = concern === 'payment' ? prepareOrganizationPlan({ sql: 'editor_product.organization_id' }) : null
  const editor = editorProductPane(slug, productId, [...members.queries, ...rules ? [rules] : [], ...plan ? [plan.query] : []])
  return { slug, statements: editor.statements, read: async resources => {
    const { organization, product, places: locations, rows } = await editor.read(resources)
    const locale = applicationLocale(event)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    const memberRows = rows.slice(0, members.queries.length)
    const savedRules = rules ? rows[members.queries.length]!.results as unknown as ProductAvailabilityRule[] : []
    const config = product.booking
    const legal = product.kind === 'service'
    const table = product.kind === 'table'
    const experience = product.kind === 'experience'
    const manages = await roleAllows({ ...organization, permissions: { products: ['update'] } })
    if (concern && !config) throw new HTTPError({ statusCode: 404, message: 'Booking settings not found' })
    if (concern && CATALOG_CONCERNS.includes(concern) && !manages) throw new HTTPError({ statusCode: 404, message: 'Booking settings not found' })
    // A consultation is one client's request: it has no guest count to limit.
    if (legal && (concern === 'capacity' || concern === 'party')) throw new HTTPError({ statusCode: 404, message: 'Booking settings not found' })
    const copy = getVerticalCopy(legal ? 'service' : 'experience', locale)
    const occurrence = legal ? t('consultation') : t('session')
    const occurrences = legal ? t('consultations') : t('sessions')
    const currency = organization.default_currency
    if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
    const digits = currencyFractionDigits(currency)
    const major = (minor: number | null | undefined) => minor === null || minor === undefined ? '' : (minor / 10 ** digits).toFixed(digits)
    const dashboard = `/dashboard/${encodeURIComponent(slug)}`
    const base = `${dashboard}/products/${encodeURIComponent(productId)}`
    const index = `${base}/booking`
    const bookingPath = `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}/booking`
    const form = (title: string, fields: CatalogField[], extra: Partial<CatalogScreenDocument> = {}, write?: Record<string, unknown>): CatalogScreenDocument => ({
      title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
      commit: { kind: 'submit_request', path: bookingPath, method: 'PUT', return_to: index, ...(write ? { base: write } : {}) }, ...extra,
    })
    const number = (key: string, label: string, value: number | null | undefined, min: number, extra: Partial<CatalogField> = {}): CatalogField =>
      ({ key, label, kind: 'number', value: value === null || value === undefined ? '' : String(value), min, ...extra })
    const toggle = (key: string, label: string, value: boolean, extra: Partial<CatalogField> = {}): CatalogField => ({ key, label, kind: 'toggle', value: String(value), ...extra })
    const radio = (key: string, label: string, value: string, choices: NonNullable<CatalogField['choices']>, extra: Partial<CatalogField> = {}): CatalogField => ({ key, label, kind: 'radio', value, choices, ...extra })
    if (product.stay) {
      if (concern) throw new HTTPError({ statusCode: 404, message: 'Booking settings not found' })
      const title = platformText(locale, 'cms_metadata.registry.booking_settings_f06170')
      return form(title, [radio('stay.confirmation_mode', title, product.stay.confirmation_mode, lodgingBookingChoices(locale), { hide_label: true })], {
        back_to: base, allow_unchanged: false, lead: t('direct_booking_settings_help'),
        commit: { kind: 'submit_request', path: bookingPath.slice(0, -'/booking'.length), method: 'PATCH',
          base: { updated_at: product.updated_at }, return_to: base },
      })
    }
    const guests = copy.guestsLabelPlural
    const people = legal ? t('clients') : t('guests')
    const team = members.read(memberRows).members
    const memberChoices = team.map(member => ({ value: member.id, label: member.name }))
    const hostHours = (memberId: string | null) => memberId ? `${dashboard}/team/${encodeURIComponent(memberId)}/hours` : `${dashboard}/team`
    const placeWord = legal ? t('office_5cc3f8') : t('location_e6eaea')

    if (schedule) {
      // A table is seated by its location's hours; an online offering is booked in its provider's working hours.
      if (table) throw new HTTPError({ statusCode: 404, message: 'Booking settings not found' })
      const [scheduleLocation, dayName] = schedule
      const title = product.kind === 'experience' ? t('repeating_times') : t('weekly_schedule')
      if (scheduleLocation === 'online') {
        if (dayName) throw new HTTPError({ statusCode: 404, message: 'Schedule day not found' })
        return { title, presentation: dashboardPresentation, fields: [], back_to: `${index}/schedule`, rows: config!.held_online ? [{ id: 'hours', label: t('bookable_times'), icon: 'i-lucide-clock',
          summary: t('online_value_1_follow_the_value_2_s_working_hours', { value_1: occurrences, value_2: copy.assigneeNoun }), to: hostHours(config!.assigned_member_id) }] : [] }
      }
      if (!scheduleLocation) {
        if (!locations.length) return { title, presentation: dashboardPresentation, fields: [], back_to: index,
          empty_title: legal ? t('no_offices_assigned') : t('no_physical_locations'), empty_illustration: '/images/empty-states/locations.webp', empty_group: 'locations',
          lead: t('add_this_offering_to_value_1_before_setting_its_weekly_times', { value_1: legal ? t('an_office') : t('a_location') }), groups: [{ id: 'actions', label: '' }],
          rows: [{ id: 'locations', group: 'actions', label: platformText(locale, legal ? 'cms_metadata.menu.offices' : 'cms_metadata.menu.locations'), icon: 'i-lucide-map-pin', to: `${base}/locations` }] }
        return { title, presentation: dashboardPresentation, fields: [], back_to: index, rows: locations.map(entry => {
          const placement = product.locations.find(binding => binding.location_id === entry.id)
          if (!placement) throw new Error(`Offering location ${entry.id} has no placement`)
          const active = entry.status === 'active'
          return { id: entry.id, label: entry.title, icon: 'i-lucide-map-pin', summary: [
            active ? entry.timezone ?? '' : legal ? t('office_inactive') : t('location_inactive_de72b0'),
            placement.published ? t(legal ? 'visible_at_this_office' : 'visible_at_this_location') : t(legal ? 'hidden_at_this_office' : 'hidden_at_this_location'),
            placement.active ? legal ? t('available_at_this_office') : t('accepting_bookings') : legal ? t('unavailable_at_this_office') : t('bookings_paused'),
          ].filter(Boolean).join(' · '),
          ...(active ? { to: `${index}/schedule?location_id=${encodeURIComponent(entry.id)}`, document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, `booking/schedule/${entry.id}`) } } : {}) }
        }) }
      }
      const located = locations.find(entry => entry.id === scheduleLocation)
      if (!located || located.status !== 'active') throw new HTTPError({ statusCode: 404, message: 'Schedule location not found' })
      const times = (weekday: number) => savedRules.filter(rule => rule.weekday === weekday).map(rule => rule.start_time.slice(0, 5))
      if (!dayName) return { title: located.title, presentation: dashboardPresentation, fields: [], back_to: `${index}/schedule`, rows: WEEKDAYS.map(([name, weekday]) => ({
        id: name, label: t(name), summary: times(weekday).join(', ') || t(legal ? 'no_consultations' : 'no_sessions'), to: `${index}/schedule/${name}?location_id=${encodeURIComponent(scheduleLocation)}`,
        document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, `booking/schedule/${scheduleLocation}/${name}`) } })) }
      const day = WEEKDAYS.find(([name]) => name === dayName)
      if (!day) throw new HTTPError({ statusCode: 404, message: 'Schedule day not found' })
      if (!located.timezone) throw new HTTPError({ statusCode: 409, message: `Set an IANA timezone for ${located.title} before editing its weekly times`, data: { code: 'LOCATION_TIMEZONE_REQUIRED', field: 'locations.timezone', location_id: located.id } })
      return { title: t(day[0]), presentation: dashboardPresentation, rows: [], save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
        lead: t('these_times_repeat_every_value_1_in_value_2', { value_1: t(day[0]), value_2: timezoneLabel(located.timezone) }),
        fields: [{ key: 'start_times', label: t('add_a_start_time'), kind: 'tags', value: '', values: times(day[1]), optional: true, placeholder: 'HH:MM' }],
        commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}/availability`, method: 'PUT',
          base: { location_id: scheduleLocation, weekday: day[1] }, return_to: `${index}/schedule?location_id=${encodeURIComponent(scheduleLocation)}` } }
    }
    const workingHours = radio('scheduling_mode', t('book_the_value_1_s_working_hours', { value_1: copy.assigneeNoun }), config?.scheduling_mode ?? 'business', [
      { value: 'business', label: t('off_ca7981') }, { value: 'provider', label: t('on') }], { hint: t('value_1_choose_from_the_value_2_s_own_hours_instead_of', { value_1: people, value_2: copy.assigneeNoun }) })
    // An attorney books their own working hours, so choosing one is choosing those hours.
    const assignee = radio('assigned_member_id', copy.assigneeLabel, config?.assigned_member_id ?? '', memberChoices, legal ? { hint: t('each_consultation_is_booked_in_the_attorney_s_working_hours_and_every') } : {})
    if (!concern && !config) {
      if (!manages) return { title: platformText(locale, 'cms_metadata.registry.booking_948e03'), presentation: dashboardPresentation, fields: [], back_to: base, rows: [] }
      // Nothing is set up yet: the index is the form that sets it up.
      return form(legal ? t('consultation_calendar') : t('booking_calendar'), [
        assignee,
        ...(legal ? [] : [workingHours]),
        ...(table ? [number('duration_minutes', t('table_held_for_minutes'), null, 1), number('seating_interval_minutes', t('a_seating_every_minutes'), null, 5, { max: 1440 })] : []),
      ], { allow_unchanged: true, require_valid_save: true, lead: t('set_up_times_for_value_1_to_book_removing_the_calendar_deletes', { value_1: guests }) }, legal ? { scheduling_mode: 'provider' } : undefined)
    }
    if (concern === 'duration') return form(t('duration'), [number('duration_minutes', t('duration_in_minutes'), config!.duration_minutes, 1, { figure: { step: 1 } })],
      { allow_unchanged: false, lead: t('how_long_does_each_value_1_last_existing_appointments_keep_their_saved', { value_1: occurrence }) })
    if (concern === 'seatings') return form(t('seatings'), [number('duration_minutes', t('table_held_for_minutes'), config!.duration_minutes, 1), number('seating_interval_minutes', t('a_seating_every_minutes'), config!.seating_interval_minutes, 5, { max: 1440 })],
      { lead: t('tables_are_seated_from_each_opening_in_this_location_s_hours_every') })
    if (concern === 'capacity') {
      const capacity = config!.default_capacity
      return form(t('guest_limit'), [
        radio('capacity_choice', '', capacity === null ? 'unlimited' : capacity === 1 ? 'one' : capacity === 0 ? 'closed' : 'group', [
          { value: 'one', label: t('one_value_1', { value_1: copy.guestLabel }), body: { default_capacity: 1 } },
          { value: 'group', label: t('a_group_of_value_1', { value_1: guests }), body: {} },
          { value: 'unlimited', label: t('no_value_1_limit', { value_1: copy.guestLabel }), body: { default_capacity: null } },
          { value: 'closed', label: t('closed_to_new_value_1', { value_1: guests }), body: { default_capacity: 0 } },
        ]),
        number('default_capacity', t('maximum_value_1_per_value_2', { value_1: guests, value_2: occurrence }), capacity !== null && capacity > 1 ? capacity : null, 2, { visible_when: [{ field: 'capacity_choice', values: ['group'] }] }),
      ], { lead: t('how_many_value_1_can_book_the_same_value_2_existing_appointments', { value_1: guests, value_2: occurrence, value_3: copy.guestLabel }) })
    }
    if (concern === 'notice') {
      const saved = config!.advance_notice_minutes ?? 0
      const options = noticeOptions(locale)
      const choices: NonNullable<CatalogField['choices']> = options.map(({ value, ...option }) => ({ ...option, value: String(value), body: { advance_notice_minutes: value } }))
      if (!options.some(option => option.value === saved)) choices.push({ value: String(saved), label: noticeSummary(saved, locale), body: { advance_notice_minutes: saved } })
      return form(t('advance_notice'), [radio('notice_choice', '', String(saved), choices)], { lead: t('how_much_notice_do_you_need_before_a_value_1_value_2', { value_1: occurrence, value_2: people }) })
    }
    if (concern === 'confirmation') return form(t('confirmation'), [radio('confirmation_mode', '', config!.confirmation_mode, [
      { value: 'instant', label: t('confirm_automatically') }, { value: 'review', label: t('review_each_request') }])],
    { lead: t('confirm_value_1_as_soon_as_value_2_value_3_or_review', { value_1: legal ? t('consultations') : t('bookings'), value_2: guests, value_3: legal ? t('request_a_time') : t('reserve') }) })
    if (concern === 'assignment') {
      // A chosen member guests can't see yet: their profile is one step away.
      const host = team.find(member => member.id === config!.assigned_member_id)
      const unpublished = host && host.scheduling?.public_approved !== 1 ? host : null
      return form(copy.assigneeLabel, [assignee, ...(legal ? [] : [{ ...workingHours, disabled: config!.held_online }])], {
        lead: legal ? t('choose_an_attorney_for_new_consultations_clients_book_the_attorney_s_working') : t('who_runs_it_value_1_see_the_value_2_s_published_profile', { value_1: people, value_2: copy.assigneeNoun }),
        rows: unpublished ? [{ id: 'profile', label: t('edit_value_1_s_profile', { value_1: unpublished.name }), icon: 'i-lucide-user-round', to: `${dashboard}/team/${encodeURIComponent(unpublished.id)}/profile` }] : [],
      }, legal ? { scheduling_mode: 'provider' } : undefined)
    }
    if (concern === 'party') return form(t('party_size'), [
      number('party_size_min', t('fewest_value_1', { value_1: guests }), config!.party_size_min, 1, { optional: true }),
      number('party_size_max', t('most_value_1', { value_1: guests }), config!.party_size_max, 1, { optional: true })], { lead: t('the_smallest_and_largest_party_one_booking_takes_larger_parties_are_asked') })
    if (concern === 'guest-terms') return form(legal ? t('client_requirements') : t('guest_requirements'), [
      number('minimum_guest_age', t('minimum_age'), config!.minimum_guest_age, 0, { optional: true, hint: t('leave_empty_for_all_ages') }),
      toggle('accessibility_contact_required', t('ask_value_1_who_need_access_support_to_contact_you_first', { value_1: guests }), config!.accessibility_contact_required),
      { key: 'deposit_minor', label: legal ? t('retainer_in_trust') : t('refundable_deposit'), kind: 'money', suffix: currency, value: major(config!.deposit_minor), optional: true, minor_digits: digits, hint: t('each_new_booking_asks_for_it_leave_empty_for_none') },
    ], { lead: t('shown_to_value_1_before_they_book_and_kept_with_each_booking', { value_1: guests }) })
    if (concern === 'location') return form(t('meeting_format'), [toggle('held_online', t('held_online'), config!.held_online, { disabled: config!.scheduling_mode !== 'provider' && !config!.held_online })], {
      lead: t('enable_online_value_1_in_the_value_2_s_working_hours_edit', { value_1: legal ? t('consultations') : t('booking'), value_2: copy.assigneeNoun, value_3: placeWord }),
      rows: config!.scheduling_mode !== 'provider' ? [{ id: 'assignment', label: t('book_the_value_1_s_working_hours', { value_1: copy.assigneeNoun }), icon: 'i-lucide-clock', to: `${index}/assignment`,
        document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, 'booking/assignment') } }] : [],
    })
    if (concern === 'payment') {
      const entitled = getPlanEntitlements(plan!.read(rows.at(-1)!, organization.id)).payments === true
      const canUpgrade = !entitled && !config!.online_payment_required && await roleAllows({ ...organization, permissions: { billing: ['update'] } })
      const payments = offers(normalizeVertical(organization.vertical) as OrganizationVertical, locale).find(item => item.id === 'payments')
      const shown = [{ field: 'online_payment_required', values: ['true'] }]
      const deposit = [{ field: 'upfront', values: ['deposit'] }]
      const basis = (key: string, label: string, whole?: string) => radio(key, label, '', [
        { value: 'per_guest', label: t('per_value_1', { value_1: copy.guestLabel }) }, { value: 'per_booking', label: t('once_per_booking'), ...(whole ? { description: whole } : {}) }])
      return form(t('payment'), [
        toggle('online_payment_required', t('require_online_payment_for_paid_value_1', { value_1: occurrences }), config!.online_payment_required, { disabled: !entitled && !config!.online_payment_required }),
        // A seat's price is paid by each guest; a table's deposit once for the whole party.
        { ...basis('payment_basis', t('the_price_is_paid'), table ? t('a_deposit_for_the_whole_party') : t('one_price_for_the_whole_party')), value: config!.payment_basis, visible_when: shown },
        radio('upfront', t('what_value_1_pay_when_they_book', { value_1: people.toLowerCase() }), config!.prepayment_minor === null ? 'full' : 'deposit', [
          { value: 'full', label: t('the_full_price'), body: { prepayment_minor: null, prepayment_basis: null, prepayment_refundable: null } },
          { value: 'deposit', label: t('a_deposit'), description: t('the_rest_is_paid_to_you_at_the_value_1', { value_1: occurrence }), body: {} }], { visible_when: shown }),
        { key: 'prepayment_minor', label: t('deposit_amount'), kind: 'money', suffix: currency, value: major(config!.prepayment_minor), minor_digits: digits, visible_when: [...shown, ...deposit] },
        { ...basis('prepayment_basis', t('the_deposit_is_paid')), value: config!.prepayment_basis ?? 'per_booking', visible_when: [...shown, ...deposit] },
        radio('prepayment_refundability', t('non_refundable_deposit'), config!.prepayment_refundable ? 'refundable' : 'non_refundable', [
          { value: 'refundable', label: t('refundable_deposit'), body: { prepayment_refundable: true } },
          { value: 'non_refundable', label: t('non_refundable_deposit'), body: { prepayment_refundable: false } }],
        { visible_when: [...shown, ...deposit], hint: t('value_1_who_cancel_don_t_get_the_deposit_back_if_you', { value_1: people }) }),
        number('payment_min_party_size', t('only_for_parties_of_at_least'), config!.payment_min_party_size, 1, { optional: true, hint: t('leave_empty_to_take_payment_from_every_party'), visible_when: shown }),
      ], {
        lead: t('value_1_pay_before_their_booking_is_made_free_value_2_remain_bookable', { value_1: people, value_2: occurrences }),
        // Online payment comes with a plan, as Google Calendar sync does: whoever manages billing sees the offer, anyone else who to ask.
        ...canUpgrade && payments ? { cards: [offerCard(payments, dashboard, `${index.slice(dashboard.length + 1)}/payment`)] } : {},
        rows: entitled || config!.online_payment_required || canUpgrade ? [] : [{ id: 'locked', label: platformText(locale, 'cms.an_owner_of_value_1_can_turn_this_on_from_plan_and', { value_1: organization.name }) }],
      })
    }

    // The index: one row per concern, each opening its own leaf.
    const row = (id: string, label: string, summary: string): CatalogRow =>
      ({ id, label, summary, to: `${index}/${id}`, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, `booking/${id}`) } })
    const items: CatalogRow[] = []
    const located = place ? locations.find(entry => entry.id === place) : null
    if (place && !located) throw new HTTPError({ statusCode: 404, message: 'Schedule location not found' })
    if (config) {
      const money = (minor: number) => formatMinorAmount(minor, currency)
      const host = config.assigned_member_id ? team.find(member => member.id === config.assigned_member_id) : null
      const parties = config.payment_min_party_size ? ` · ${t('parties_of_value_1', { value_1: config.payment_min_party_size })}` : ''
      const deposit = (amount: string) => config.prepayment_basis === 'per_guest'
        ? t(config.prepayment_refundable ? 'value_1_deposit_per_guest' : 'value_1_non_refundable_deposit_per_guest', { value_1: amount })
        : t(config.prepayment_refundable ? 'value_1_deposit_per_booking' : 'value_1_non_refundable_deposit_per_booking', { value_1: amount })
      items.push(
        table ? row('seatings', t('seatings'), t('value_1_minutes_each_every_value_2_minutes', { value_1: config.duration_minutes ?? '', value_2: config.seating_interval_minutes ?? '' }))
          : row('duration', t('duration'), config.duration_minutes ? t('value_1_minutes', { value_1: config.duration_minutes }) : t('choose_a_duration')),
        ...(!manages ? [] : experience || legal
          ? [row('location', t('meeting_format'), config.held_online ? t(legal ? 'online_consultations_available' : 'online_booking_available')
            : product.locations.length ? t(legal ? 'at_assigned_offices' : 'at_physical_locations') : t(legal ? 'no_offices_assigned' : 'no_physical_locations_assigned'))]
          : located ? [{ id: 'location', label: t('meeting_location'), summary: located.title }] : [row('location', t('meeting_location'), config.held_online ? t('online') : t('not_set'))]),
        // A consultation is one client's request: a practice area has no guest limit or party size.
        ...(legal ? [] : [row('capacity', t('guest_limit'), config.default_capacity === null ? t('no_value_1_limit', { value_1: copy.guestLabel })
          : config.default_capacity === 1 ? t('one_value_1_per_value_2', { value_1: copy.guestLabel, value_2: occurrence })
            : config.default_capacity === 0 ? t('closed_to_new_value_1', { value_1: guests }) : t('up_to_value_1_value_2_per_value_3', { value_1: config.default_capacity, value_2: guests, value_3: occurrence })),
        row('party', t('party_size'), config.party_size_min === null && config.party_size_max === null ? t('any_party_the_times_have_room_for')
          : config.party_size_max === null ? t('value_1_or_more', { value_1: config.party_size_min! }) : t('value_1_to_value_2', { value_1: config.party_size_min ?? 1, value_2: config.party_size_max }))]),
        row('guest-terms', legal ? t('client_requirements') : t('guest_requirements'), [
          config.minimum_guest_age ? t('ages_value_1', { value_1: config.minimum_guest_age }) : null,
          config.accessibility_contact_required ? t('access_support_by_contact') : null,
          config.deposit_minor ? t(legal ? 'retainer_value_1' : 'refundable_deposit_value_1', { value_1: money(config.deposit_minor) }) : null,
        ].filter(Boolean).join(' · ') || t('none')),
        ...(manages ? [row('assignment', copy.assigneeLabel, !config.assigned_member_id ? t('unassigned') : !host ? t('assigned_member_not_found_in_this_business')
          : `${host.name}${(experience || legal) && host.scheduling?.public_approved !== 1 ? t('profile_not_published') : ''}`)] : []),
        row('confirmation', t('confirmation'), config.confirmation_mode === 'instant' ? t('confirm_automatically') : t('review_each_request')),
        row('notice', t('advance_notice'), noticeSummary(config.advance_notice_minutes, locale)),
      )
      const hostBooked = experience || legal ? config.scheduling_mode === 'provider' : config.held_online
      if (hostBooked) items.push({ id: 'hours', label: t('bookable_times'), icon: 'i-lucide-clock', summary: t('the_value_1_s_working_hours', { value_1: copy.assigneeNoun }), to: hostHours(config.assigned_member_id) })
      // A table is seated through its location's opening hours: its length and interval are its schedule.
      const seatedAt = table ? locations[0] : null
      if (seatedAt) items.push({ id: 'opening-hours', label: t('bookable_times'), icon: 'i-lucide-store', summary: t('value_1_s_opening_hours_special_hours_and_closures', { value_1: seatedAt.title }), to: `${dashboard}/locations/${encodeURIComponent(seatedAt.slug)}/hours` })
      // Defaults above belong to the offering; weekly times belong to the chosen physical location.
      if (!table && locationId !== 'online' && (!config.held_online || experience && (located || product.locations.length))) {
        const days = located ? WEEKDAYS.filter(([, weekday]) => savedRules.some(rule => rule.weekday === weekday)).map(([name]) => t(name)).join(', ') : ''
        if (!experience) items.push({ ...row('schedule', t('weekly_schedule'), !located ? t(legal ? 'choose_an_office' : 'choose_a_physical_location') : `${located.title} · ${days || t('no_weekly_times_set')}`),
          to: `${index}/schedule${located ? `?location_id=${encodeURIComponent(located.id)}` : ''}`, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, located ? `booking/schedule/${located.id}` : 'booking/schedule') } })
        items.push({ id: 'availability', label: t('availability'), icon: 'i-lucide-calendar-days', summary: t('add_or_change_value_1_times_in_calendar', { value_1: legal ? t('consultation') : t('bookable') }),
          to: `${dashboard}/calendar?${new URLSearchParams({ product_id: productId, ...(locationId ? { location_id: locationId } : {}) })}` })
      }
      items.push(row('payment', t('payment'), !config.online_payment_required ? t('no_payment_collected_at_booking')
        : config.prepayment_minor !== null ? `${deposit(money(config.prepayment_minor))}${parties}`
          : `${config.payment_basis === 'per_booking' ? t('paid_once_per_booking') : t('online_payment_required_for_paid_value_1', { value_1: occurrences })}${parties}`))
    }
    if (config && manages) items.push({ id: 'remove', label: legal ? t('consultation_calendar') : t('booking_calendar'), summary: '', value: t('remove'),
      action: { kind: 'request', label: t('remove'), requests: [{ path: bookingPath, method: 'DELETE' }],
        confirm: { title: legal ? t('consultation_calendar') : t('booking_calendar'), detail: t('set_up_times_for_value_1_to_book_removing_the_calendar_deletes', { value_1: guests }), confirm_label: t('remove'), cancel_label: t('cancel') } } })
    return { title: platformText(locale, 'cms_metadata.registry.booking_948e03'), presentation: dashboardPresentation, fields: [], back_to: base, rows: items }
  } }
}
