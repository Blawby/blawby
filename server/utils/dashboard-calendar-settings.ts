import { CalendarDate, getDayOfWeek } from '@internationalized/date'
import { HTTPError, type H3Event } from 'nitro'
import { accountAvailabilityPath, accountScreenReference } from '~/shared/account-screen'
import { calendarSettingsLink, calendarSettingsQuery, CALENDAR_SETTINGS_LEAVES } from '~/shared/calendar-settings'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { changeNightPrice, STAY_EXTRA_PERSON_PRICE, STAY_PRICING_RULE_TYPES, STAY_RESTRICTED_WEEKDAY_FIELDS, STAY_STANDARD_FEE_TYPES, stayWeekendPrice, type StayPricingRuleType, type StayStandardFeeType } from '~/shared/bookings'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { calendarExportUrl, prepareConnectedCalendars } from '~/server/domain/stay-connected-calendars'
import { prepareStayHomeCards, prepareStayHomeCore, stayAccessFor } from '~/server/domain/stays'
import { finishCatalogDocument } from './dashboard-catalog'
import { DURATION_DISCOUNTS, stayDiscountRows, stayHomeForm, stayPriceScreen, stayWeekendSummary, type CalendarSettingsContext } from './stay-home-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { INTEGRATION_SCOPES } from '~/shared/organization-settings'
import { integrationDefinition } from '~/shared/integrations'
import { offer, offerDestination, offerRow } from '~/shared/offers'
import { hoursSummary } from '~/shared/availability-settings'
import { platformText } from '~/shared/platform-locales'
import { parseOpeningHours } from '~/shared/reservation-hours'
import { addLocalDays, formatCalendarDate, formatTimestamp, isValidCalendarDate } from '~/utils/timezone'
import { rolesAllowing, roleMatchesSql } from '~/utils/organization-access'
import { prepareOrganizationPlan } from './billing-access'
import { getPlanEntitlements } from './billing-entitlements'
import { applicationLocale } from './localization'
import { readMemberPane, type MemberPane } from './dashboard-context'
import { assertProductEditorRole, prepareDashboardLocationOverview } from './dashboard-editor-resources'
import { locationHoursScreens } from './location-hours-screen'
import { stayAvailabilitySettings, stayCancellationRows, stayRulesLeaf } from './listing-screen'
import { calendarCoverageQuery } from '~/server/domain/member-scheduling'
import { calendarConnectionQuery, calendarSettingsFromRows } from './google-calendar'
import { BATCH_VIEWER, isOrganizationWideRole, memberAccessPrincipal, roleAllows } from './member-access'

export async function readDashboardCalendarSettings(event: H3Event, path: string, requestedOrg?: unknown) {
  return { document: await readMemberPane(event, calendarSettingsPane(event, path, requestedOrg)) }
}

/** A calendar settings screen: its statements under the viewer's membership, and the screen its section draws from their rows. */
export function calendarSettingsPane(event: H3Event, path: string, requestedOrg?: unknown): MemberPane<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const text = (key: string) => platformText(locale, `cms.${key}`)
  if (!path.startsWith('/dashboard/')) throw new HTTPError({ statusCode: 404, message: 'Calendar settings were not found' })
  const url = new URL(path, event.url.origin)
  const alias = /^\/dashboard\/([a-zA-Z0-9_-]+)\/integrations\/google-calendar$/.exec(url.pathname)
  const match = alias ?? /^\/dashboard\/([a-zA-Z0-9_-]+)\/calendar\/settings(\/.*)?$/.exec(url.pathname)
  if (!match || url.origin !== event.url.origin || url.hash) throw new HTTPError({ statusCode: 404, message: 'Calendar settings were not found' })
  const slug = match[1]!
  const section = alias ? '/availability/google-calendar' : match[2] ?? ''
  const scope = Object.fromEntries(calendarSettingsQuery(Object.fromEntries(url.searchParams)))
  if (requestedOrg !== undefined && requestedOrg !== slug || ['location_id', 'settings_location_id'].some(key => url.searchParams.getAll(key).length > 1
    || url.searchParams.has(key) && !scope[key]) || scope.settings_location_id && scope.location_id && scope.settings_location_id !== scope.location_id) {
    throw new HTTPError({ statusCode: 400, message: 'Choose one matching workspace and calendar location' })
  }
  if (scope.calendar_day && !isValidCalendarDate(scope.calendar_day)) throw new HTTPError({ statusCode: 400, message: 'Choose a valid calendar date' })
  if (section === '/stay' || section.startsWith('/stay/')) return staySettingsPane(event, slug, scope, section.slice('/stay/'.length))
  if (!['', '/availability', '/availability/hours', '/availability/google-calendar',
    ...CALENDAR_SETTINGS_LEAVES.map(leaf => '/availability/hours/' + leaf)].includes(section)) {
    throw new HTTPError({ statusCode: 404, message: 'Calendar settings were not found' })
  }
    const locationId = scope.settings_location_id ?? scope.location_id
    const locationPlan = locationId ? prepareDashboardLocationOverview({ id: locationId }) : null
    const managedOrg = { sql: `CASE WHEN ${BATCH_VIEWER.organizationWide} = 1 THEN ${BATCH_VIEWER.organization} END` }
    const plan = prepareOrganizationPlan(managedOrg)
    const locationQueries = locationPlan?.queries ?? []
    // From any workspace calendar view, Settings lists the homes the viewer manages, each opening its calendar settings, then the workspace's
    // availability; read in its batch, with each home's cover photo as the homes list shows it.
    const homesPlan = section === '' ? prepareStayHomeCards() : null
    const statements = [
      ...locationQueries, plan.query, calendarConnectionQuery(managedOrg),
      calendarCoverageQuery({ organization: managedOrg.sql, user: BATCH_VIEWER.user,
        admin: roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ members: ['read'] })) }),
      ...homesPlan?.queries ?? [],
    ]
    const own = statements.length - (homesPlan?.queries.length ?? 0)
    return { slug, statements, read: async ({ rows, organization, env }) => {
    const location = locationPlan?.read(rows.slice(0, locationQueries.length), organization)
    const loc = location?.location.location
    const wide = isOrganizationWideRole(organization.role)
    const personal = await roleAllows({ ...organization, permissions: { scheduling: ['own'] } })
    const link = (suffix = '') => calendarSettingsLink(slug, scope, suffix)
    const screen = (title: string, rows: CatalogRow[] = []): CatalogScreenDocument => ({
      title, rows, fields: [], presentation: dashboardPresentation,
    })
    const availability = link('/availability')
    const returnQuery = calendarSettingsQuery(scope)
    const originDay = returnQuery.get('calendar_day')
    returnQuery.delete('calendar_day')
    returnQuery.delete('settings_location_id')
    const back_to = `/dashboard/${encodeURIComponent(slug)}/calendar${originDay ? '/' + originDay : ''}${returnQuery.size ? '?' + returnQuery : ''}`
    const hours = loc ? parseOpeningHours(loc.opening_hours) : null
    const profile = accountAvailabilityPath(organization.id)
    // Each section is built only when it is the one opened.
    const docs: Record<string, () => CatalogScreenDocument | Promise<CatalogScreenDocument>> = {
      '': async () => {
        const access = homesPlan ? await stayAccessFor(memberAccessPrincipal(organization, { env, event })) : null
        const homes = homesPlan && access?.manage && !access.operationalOnly ? homesPlan.read(rows.slice(own)) : []
        const workspace: CatalogRow = { id: 'availability', label: text('availability'), icon: 'i-lucide-calendar-clock', symbol: 'calendar.badge.clock', ...availability }
        // With no homes, Settings opens Availability beside it, its one row.
        if (!homes.length) return { ...screen(text('settings'), [workspace]), auto_open: availability.to, back_to, back_label: text('done') }
        return { ...screen(text('settings'), [
          ...homes.map(home => ({ id: home.product_id, label: home.internal_name, image: home.photos[0]?.url ?? null, image_fit: 'cover' as const, icon: 'i-lucide-house', symbol: 'house',
            ...home.name !== home.internal_name ? { summary: home.name } : {},
            ...calendarSettingsLink(slug, { ...scope, product_id: home.product_id }, '/stay') })),
          workspace,
        ]), image_size: 48, back_to, back_label: text('done') }
      },
      '/availability': () => ({ ...screen(text('availability'), [
        ...(loc ? [{ id: 'hours', label: text('hours'), icon: 'i-lucide-clock', symbol: 'clock', summary: hoursSummary(hours, locale), ...link('/availability/hours') }] : []),
        ...(personal ? [{ id: 'your-availability', label: 'Profile & availability', icon: 'i-lucide-calendar-clock', symbol: 'calendar.badge.clock',
          to: profile + '?' + new URLSearchParams({ calendar_return: availability.to }), document: accountScreenReference(profile, availability.to) }] : []),
        ...(wide ? [{ id: 'google-calendar', label: 'Google Calendar', icon: 'i-logos-google-calendar', symbol: 'calendar', ...link('/availability/google-calendar') }] : []),
      ]), back_to: link().to }),
    }
    if (loc) {
      const base = '/availability/hours'
      const screens = locationHoursScreens({ locale, slug, loc, link: suffix => link(base + suffix), back_to: link(base).to, index_back_to: availability.to })
      docs[base] = () => screens.index
      for (const leaf of CALENDAR_SETTINGS_LEAVES) docs[`${base}/${leaf}`] = () => screens.leaf(`/${leaf}`)!
    }
    if (wide) {
      const api_path = `/api/organizations/${encodeURIComponent(organization.id)}/integrations/google-calendar`
      const google = '/availability/google-calendar'
      const definition = integrationDefinition('google-calendar', locale)
      const googleScreen = { ...screen(definition.name), back_to: availability.to }
      docs[google] = async () => {
        const account = calendarSettingsFromRows(rows.slice(locationQueries.length + 1))
        const entitled = getPlanEntitlements(plan.read(rows[locationQueries.length]!, organization.id)).calendar_sync === true
        const canManageBilling = await roleAllows({ ...organization, permissions: { billing: ['update'] } })
        const unlocked = entitled || (account.calendar !== null && account.calendar.status !== 'disabled')
        const sync = offer('calendar_sync', locale)
        return {
          ...googleScreen,
          intro: { icon: definition.logo, title: definition.purpose,
            ...(!account.calendar || account.calendar.status === 'disabled' ? { heading: text('what_you_get') } : {}),
            rows: !account.calendar || account.calendar.status === 'disabled'
              ? definition.gains.map((gain, index) => ({ id: `gain:${index}`, label: gain.title, summary: gain.text, icon: gain.icon })) : [] },
          // What the sync brings, for a plan without it: the plan's owner gets the upgrade, anyone else the owner's name.
          rows: !unlocked && canManageBilling ? [offerRow(sync, locale, offerDestination(sync, `/dashboard/${encodeURIComponent(slug)}`))] : [],
          organization_calendar: {
            ...account, entitled, api_path, scopes: [...INTEGRATION_SCOPES['google-calendar']],
            ...(account.calendar ? { calendar_link: `https://calendar.google.com/calendar/u/0/r?cid=${btoa(account.calendar.calendar_id).replace(/=+$/, '')}` } : {}),
            authorization_path: `/api/dashboard/connection-authorization?${new URLSearchParams({ org: slug })}`,
            labels: { permission: definition.asks, retry: text('retry'), connect: text('connect_google_calendar'), disconnect: text('disconnect_google_calendar'),
              disconnect_confirmation: text('disconnect_google_calendar_from_this_workspace'), cancel: text('cancel'), failure: text('google_calendar_could_not_be_updated'),
              ...(!unlocked && !canManageBilling ? { locked: platformText(locale, 'cms.an_owner_of_value_1_can_turn_this_on_from_plan_and', { value_1: organization.name }) } : {}),
              ...(account.calendar ? { connected: platformText(locale, 'cms.connected_on_value_1', { value_1: formatTimestamp(account.calendar.created_at, locale, organization.timezone, { dateStyle: 'medium' }) }) } : {}),
              checking: text('check_for_conflicts'), bookings: text('add_bookings_to'), disconnecting: text('disconnecting'),
              coverage: account.coverage ? platformText(locale, 'cms.value_1_of_value_2_team_members_checking_their_calendar', { value_1: account.coverage.checking, value_2: account.coverage.members }) : text('team_members_checking_their_calendar'),
              conflict_detail: text('times_someone_is_busy_in_google_calendar_can_t_be_booked_with'),
              bookings_detail: text('every_booking_appears_here_with_the_guest_s_name_it_updates_when') },
          },
        }
      }
    }
    const build = docs[section]
    if (!build) throw new HTTPError({ statusCode: 404, message: 'Calendar settings were not found for this workspace and location' })
    const document = await build()
    return alias ? { ...document, back_to: `/dashboard/${encodeURIComponent(slug)}/integrations` } : document
  } }
}

/** Airbnb's Service Animals and Emotional Support Animals Policy, which its Fees screen links beside the pet fee. */
const AIRBNB_SERVICE_ANIMALS_HELP = 'https://www.airbnb.com/help/article/4239'

const STAY_CATEGORIES = { pricing: 'pricing', discounts: 'discount_rules', availability: 'availability', cancellations: 'cancellations' } as const

/** The listing's availability and cancellation editors, which the calendar's settings open in place. */
const LISTING_LEAVES = /^(minimum-nights|maximum-nights|advance-notice|preparation-time|availability-window|gap-nights|last-minute-window|last-minute-minimum|check-in-day|cancellation-(standard|long-term|additional))$/

function staySettingsPane(event: H3Event, slug: string, scope: Record<string, string>, field: string): MemberPane<CatalogScreenDocument> {
  const product = scope.product_id
  if (!product) throw new HTTPError({ statusCode: 404, message: 'Choose a home to open its calendar settings' })
  const category = scope.category ?? 'pricing'
  if (!Object.hasOwn(STAY_CATEGORIES, category)) throw new HTTPError({ statusCode: 404, message: 'Calendar setting not found' })
  const locale = applicationLocale(event)
  const text = (key: string, values?: Record<string, number | string>) => platformText(locale, `cms.${key}`, values)
  const index = calendarSettingsLink(slug, scope, '/stay')
  if (field === 'connected-calendars') {
    const plan = prepareConnectedCalendars(product)
    return { slug, statements: plan.queries, read: async ({ rows, env, organization }) => {
      const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
      if (!access.manage || access.operationalOnly) throw new HTTPError({ statusCode: 403, message: 'You cannot change this home’s settings' })
      const { calendar_export_token, calendars, timezone } = plan.read(rows)
      const path = `/api/dashboard/stay-homes/${encodeURIComponent(product)}/connected-calendars?${new URLSearchParams({ org: slug })}`
      const confirm = (label: string, detail: string) => ({ title: label, detail, confirm_label: label, cancel_label: text('cancel') })
      const action = (label: string, body: Record<string, unknown>, detail: string) => ({
        kind: 'request' as const, label, requests: [{ path, method: 'POST' as const, body }], confirm: confirm(label, detail),
      })
      const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone })
      const replace = text('replace_calendar_link')
      const remove = text('remove')
      return finishCatalogDocument(event, {
        title: text('calendar_import'), lead: text('connected_calendar_intro'), presentation: dashboardPresentation,
        back_to: index.to, cancel_label: text('cancel'), save_label: text('add_calendar'), require_valid_save: true,
        link_cards_before_fields: true,
        link_cards: [{ id: 'export', title: text('connected_calendar_export_step'), url: calendarExportUrl(env, calendar_export_token),
          copy_only: true, open_label: text('open_calendar'), copy_label: text('copy_link'), copied_label: text('copied'), copy_error: text('calendar_link_copy_failed') }],
        fields: [
          { key: 'url', kind: 'url', label: text('other_website_calendar_link'), value: '', trim: true, section_heading: text('connected_calendar_import_step') },
          { key: 'name', kind: 'text', label: text('connected_calendar_name'), value: '', trim: true, max_length: 100 },
        ],
        rows: [
          ...calendars.map(calendar => ({ id: calendar.id, label: calendar.name, group: 'connections',
            summary: calendar.last_read_at ? text('connected_calendar_last_read', { value_1: date.format(new Date(calendar.last_read_at)) }) : undefined,
            ...(calendar.last_failure ? { lines: [text(calendar.last_failure)], status: 'error' as const } : {}),
            action: action(remove, { operation: 'remove', id: calendar.id }, text('remove_connected_calendar_detail')),
          })),
          { id: 'replace', group: 'export-settings', label: replace, action: action(replace, { operation: 'replace_address' }, text('replace_calendar_link_detail')) },
        ],
        groups: [{ id: 'connections', label: text('connected_calendars'), before_fields: true }, { id: 'export-settings', label: '' }],
        commit: { kind: 'submit_request', method: 'POST', path, base: { operation: 'add' }, success_key: 'message' },
      })
    } }
  }
  // The calendar's settings open the listing's own editors in place: they return here, and every screen under them keeps the Calendar tab.
  const inCalendar: CalendarSettingsContext = { back: index.to, link: path => calendarSettingsLink(slug, scope, `/stay/${path}`) }
  const plan = prepareStayHomeCore(product)
  return { slug, statements: plan.queries, read: async ({ rows, env, organization }) => {
    const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
    if (!access.manage || access.operationalOnly) throw new HTTPError({ statusCode: 403, message: 'You cannot change this home’s settings' })
    const home = plan.read(rows)
    const rules = home.calendar_rules ?? {}
    // An availability editor offers what Airbnb takes; the non-refundable option also changes there while the listing is connected.
    const mapped = field === 'cancellation-additional' ? home.channel?.status === 'connected' && home.airbnb_listings.some(listing => listing.enabled) : home.airbnb_listings.length > 0
    // The listing's availability and cancellation editors, opened here from the home's own row and returning here.
    if (LISTING_LEAVES.test(field)) {
      await assertProductEditorRole(organization)
      return finishCatalogDocument(event, stayRulesLeaf({ slug, productId: product, organizationId: organization.id, updatedAt: home.updated_at, stay: home, mapped, locale,
        screen: field.startsWith('cancellation-') ? field.replace('-', '/') : `availability/${field}`, calendar: inCalendar }))
    }
    const amount = (minor: number) => formatMinorAmount(minor, home.currency, locale, 'omit_whole_fraction')
    const number = new Intl.NumberFormat(locale)
    // Airbnb's Fees: the cleaning, pet and extra-guest fees, then its additional fees, each a card opening its own editor saved with the home's rules.
    const feeScreen = (fee: string) => {
      const currency = home.currency
      if (!isCurrencyCode(currency)) throw new Error('The home has no supported currency')
      const fees = rules.standard_fees ?? {}
      const feesIndex = calendarSettingsLink(slug, scope, '/stay/fees')
      const whole = (value: number) => amount(value * 10 ** currencyFractionDigits(currency))
      const feeId = (type: StayStandardFeeType) => type.slice('PASS_THROUGH_'.length, -'_FEE'.length).toLowerCase().replace(/_/g, '-')
      // Like Airbnb, a fee is never blank: one not charged is $0, and clearing it saves $0.
      const amountField = (key: string, label: string, value: number | undefined, extraGuest = false): CatalogField => ({
        key: `calendar_rules.${key}`, label, kind: 'number', value: value === undefined && extraGuest ? '' : String(value ?? 0), suffix: currency, figure: { step: 1, money: { currency, locale } },
        min: extraGuest ? STAY_EXTRA_PERSON_PRICE.min : 0, max: extraGuest ? STAY_EXTRA_PERSON_PRICE.max : 100_000, ...(extraGuest && { zero_allowed: true }),
      })
      const card = (id: string, label: string, value: number | undefined, unset?: string): CatalogRow => ({
        id, label, ...unset !== undefined && !value ? { summary: unset, badge: { tone: 'neutral' as const, label: text('add') } } : { summary: whole(value ?? 0), summary_style: 'title' as const },
        ...calendarSettingsLink(slug, scope, `/stay/fees/${id}`),
      })
      const heading = (id: string, label: string): CatalogRow => ({ id, label, heading: true })
      const guests = rules.guests_included
      const extraGuests = !rules.price_per_extra_person || guests == null ? text('per_night') : guests === 1 ? text('after_1_guest_per_night') : text('after_value_1_guests_per_night', { value_1: number.format(guests) })
      const additional = (Object.keys(STAY_STANDARD_FEE_TYPES) as StayStandardFeeType[]).filter(type => !['PASS_THROUGH_CLEANING_FEE', 'PASS_THROUGH_SHORT_TERM_CLEANING_FEE', 'PASS_THROUGH_PET_FEE'].includes(type))
      const form = stayHomeForm(slug, product, access, text)
      const save = (title: string, inputs: CatalogField[]) => finishCatalogDocument(event, form(title, feesIndex.to, inputs, { back_to: feesIndex.to, allow_unchanged: false, require_valid_save: true }, { updated_at: home.updated_at, calendar_rules: rules }))
      if (!fee) return {
        title: text('fees'), presentation: dashboardPresentation, fields: [], row_style: 'cards' as const, back_to: index.to, rows: [
          heading('cleaning-heading', text('pass_through_cleaning_fee')),
          card(feeId('PASS_THROUGH_CLEANING_FEE'), text('per_stay'), fees.PASS_THROUGH_CLEANING_FEE),
          card(feeId('PASS_THROUGH_SHORT_TERM_CLEANING_FEE'), text('amount_for_short_stays'), fees.PASS_THROUGH_SHORT_TERM_CLEANING_FEE, text('attract_guests_booking_1_or_2_nights_by_setting_a_lower_cleaning_fee')),
          heading('pet-heading', text('pass_through_pet_fee')),
          card(feeId('PASS_THROUGH_PET_FEE'), text('per_stay'), fees.PASS_THROUGH_PET_FEE),
          { id: 'service-animals', label: text('service_animals_stay_for_free'), footnote: true as const, value: text('learn_more'), external_url: AIRBNB_SERVICE_ANIMALS_HELP },
          heading('extra-guest-heading', text('extra_guest_fee')),
          card('extra-guest', extraGuests, rules.price_per_extra_person, text('no_extra_guest_fee')),
          heading('additional-heading', text('additional_fees')),
          ...additional.map(type => card(feeId(type), text(`${type.toLowerCase()}_per_stay`), fees[type])),
        ],
      }
      if (fee === 'extra-guest') return save(text('extra_guest_fee'), [
        { key: 'calendar_rules.guests_included', label: text('guests_included'), kind: 'number', value: guests == null ? '' : String(guests), min: 1, max: 99, figure: { step: 1 } },
        amountField('price_per_extra_person', text('price_per_extra_person'), rules.price_per_extra_person, true),
      ])
      const type = (Object.keys(STAY_STANDARD_FEE_TYPES) as StayStandardFeeType[]).find(candidate => feeId(candidate) === fee)
      if (!type) throw new HTTPError({ statusCode: 404, message: 'Fee not found' })
      return save(text(type.toLowerCase()), [amountField(`standard_fees.${type}`, text(type.toLowerCase()), fees[type])])
    }
    if (field === 'fees' || field.startsWith('fees/')) return feeScreen(field.slice('fees/'.length))
    if (field === 'nightly' || field === 'weekend') {
      const document = stayPriceScreen(event, slug, product, `price/${field}`, home, access)
      const commit = document.commit
      if (commit?.kind !== 'submit_request') throw new Error('The calendar price editor cannot save')
      return finishCatalogDocument(event, { ...document, back_to: index.to, cancel_label: undefined, save_full_width: true, commit: { ...commit, return_to: index.to } })
    }
    // The listing's own discount editors, opened here and returning here.
    if (/^(weekly|monthly|(early-bird|last-minute|trip-length)(?:\/.*)?)$/.test(field)) {
      return finishCatalogDocument(event, stayPriceScreen(event, slug, product, `price/${field}`, home, access, inCalendar))
    }
    const restrictionsTitle = text('restricted_checkin_and_checkout')
    const restrictionsId = 'restricted-check-in-checkout'
    const restrictedGroups = [
      { key: STAY_RESTRICTED_WEEKDAY_FIELDS[0], label: 'restricted_checkin', help: 'restricted_checkin_help', summary: 'no_checkin_on' },
      { key: STAY_RESTRICTED_WEEKDAY_FIELDS[1], label: 'restricted_checkout', help: 'restricted_checkout_help', summary: 'no_checkout_on' },
    ] as const
    const sunday = new CalendarDate(2024, 1, 7)
    const weekdays = Array.from({ length: 7 }, (_, index) => (index + 7 - getDayOfWeek(sunday, locale)) % 7)
    const weekday = (day: number, width: 'long' | 'short') => formatCalendarDate(addLocalDays(sunday.toString(), day), locale, { weekday: width })
    if (field === restrictionsId && category === 'availability') {
      const fields = restrictedGroups.map(({ key, label, help }): CatalogField => ({
        key, label: text(label), section_heading: text(label), hide_label: true, hint: text(help),
        kind: 'tags', choice_style: 'chips', optional: true, value: '',
        values: weekdays.filter(day => home[key].includes(day)).map(String),
        choices: weekdays.map(day => ({ value: String(day), label: weekday(day, 'long') })),
        submit: { key, format: 'integer_list' },
      }))
      const document = stayHomeForm(slug, product, access, text)(restrictionsTitle, index.to, fields, {
        back_to: index.to, allow_unchanged: false, cancel_label: undefined, save_full_width: true,
        commit: { kind: 'submit_request', method: 'PUT', return_to: index.to,
          path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/products/${encodeURIComponent(product)}/booking` },
      })
      return finishCatalogDocument(event, document)
    }
    if (field) throw new HTTPError({ statusCode: 404, message: 'Calendar setting not found' })
    // Each setting is an outlined card with its value large, as Airbnb's calendar settings.
    const card = (id: string, label: string, extra: Partial<CatalogRow> = {}): CatalogRow => ({ id, label, outlined: true, ...inCalendar.link(id), ...extra })
    const percent = new Intl.NumberFormat(locale, { style: 'percent' })
    const pricingRules = rules.pricing_rules ?? []
    // A weekly or monthly discount reads as its editor does: the stay's total at the discounted nightly price.
    const duration = DURATION_DISCOUNTS.map(({ id, nights, title }) => {
      const rule = pricingRules.find(entry => entry.rule_type === 'STAYED_AT_LEAST_X_DAYS' && entry.threshold_one === nights)
      const base = home.base_price_minor
      return card(id, text(title), { summary: text('for_value_1_nights_or_more', { value_1: number.format(nights) }), ...rule ? {
        value: percent.format(rule.price_change / 100),
        ...base !== null && base > 0 ? { value_detail: text('stay_setup_discount_estimate', { value_1: amount(changeNightPrice(base, -rule.price_change) * nights), value_2: nights }) } : {},
      } : {} })
    })
    const discountCard = (id: string, type: StayPricingRuleType): CatalogRow => {
      const { lead, entries } = stayDiscountRows(type, pricingRules, locale, text, type === 'STAYED_AT_LEAST_X_DAYS')
      return card(id, platformText(locale, STAY_PRICING_RULE_TYPES[type].message), { summary: lead,
        ...entries.length ? { lines: entries.map(entry => `${entry.percent} · ${entry.window}`), summary_lines: 3 } : {} })
    }
    const weekend = rules.weekend_adjustment_percent
    const weekendPrice = weekend === undefined ? null : stayWeekendPrice(home.base_price_minor, weekend, home.currency)
    const availability = stayAvailabilitySettings(home, locale, mapped).entries
    const setting = (id: string, large = false) => {
      const entry = availability.find(candidate => candidate.id === id)!
      return card(id, entry.field.label, { summary: entry.summary, ...large && entry.field.value !== '' && { summary: number.format(Number(entry.field.value)), summary_style: 'title' as const } })
    }
    const fields = {
      pricing: () => [
        card('nightly', text('per_night'), home.base_price_minor === null ? { summary: text('not_set') } : { value: amount(home.base_price_minor), value_align: 'end' as const }),
        card('weekend', text('stay_setup_weekend_adjustment'), weekend === undefined || weekendPrice === null ? { summary: stayWeekendSummary(home, locale, text) }
          : { value: new Intl.NumberFormat(locale, { style: 'percent', signDisplay: 'exceptZero' }).format(weekend / 100), value_align: 'end', summary: text('weekend_price_for_friday_and_saturday', { amount: amount(weekendPrice) }) }),
        card('fees', text('fees'), { summary: text('fees_summary') }),
      ],
      discounts: () => [
        ...duration,
        discountCard('last-minute', 'BOOKED_WITHIN_AT_MOST_X_DAYS'),
        discountCard('early-bird', 'BOOKED_BEYOND_AT_LEAST_X_DAYS'),
        discountCard('trip-length', 'STAYED_AT_LEAST_X_DAYS'),
      ],
      availability: () => [
        { id: 'availability-heading', label: text('availability'), summary: text('these_settings_apply_to_all_nights_unless_you_customize_them_by_date'), heading: true as const },
        setting('minimum-nights', true), setting('maximum-nights', true),
        setting('advance-notice'), setting('preparation-time'), setting('availability-window'),
        setting('gap-nights'), setting('last-minute-window'), setting('last-minute-minimum'),
        card(restrictionsId, restrictionsTitle, { summary: restrictedGroups.flatMap(({ key, summary }) => home[key].length
          ? [text(summary, { value_1: new Intl.ListFormat(locale).format(weekdays.filter(day => home[key].includes(day)).map(day => weekday(day, 'short'))) })]
          : []).join(' · ') || text('none') }),
        { id: 'connect-calendars-heading', label: text('connect_calendars'), summary: text('sync_all_of_your_hosting_calendars'), heading: true as const },
        card('connected-calendars', text('connect_to_another_website')),
      ],
      cancellations: () => stayCancellationRows(slug, home.product_id, locale, home, inCalendar),
    }
    return {
      title: text('settings'), lead: home.internal_name, presentation: dashboardPresentation, fields: [], row_style: 'cards', rows: fields[category as keyof typeof fields](),
      // Back is Settings' list of homes, its parent in the route table; its Done returns to the calendar the host came from.
      back_to: calendarSettingsLink(slug, { ...scope, product_id: undefined, category: undefined }).to,
      filter_label: text('settings'), active_filter: category,
      filters: Object.entries(STAY_CATEGORIES).map(([value, label]) => ({ value, label: text(label), ...calendarSettingsLink(slug, { ...scope, category: value }, '/stay') })),
    }
  } }
}
