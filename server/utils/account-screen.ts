import { isAPIError } from 'better-auth/api'
import { HTTPError, type H3Event } from 'nitro'
import { ACCOUNT_AVATAR_MAX_BYTES, ACCOUNT_PHONE_OTP_LENGTH, ACCOUNT_LOGIN_PATH, ACCOUNT_MENU_PATH, ACCOUNT_NOTIFICATIONS_PATH, ACCOUNT_SETTINGS_DESTINATION, ACCOUNT_WORKSPACE_PICKER, getThemeOptions, accountAvailabilityPath, accountRows, accountScreenReference, accountSignOutRow, accountWorkspaceDeletionPath, describeDevice, paymentAmountLabel, paymentHeadline, paymentWhenLabel, paymentYearLabel, type AccountScreenView } from '~/shared/account-screen'
import { scopedAvailabilityReturn } from '~/shared/calendar-settings'
import { deviceNotificationControl } from '~/server/utils/device-notifications'
import { menuInstallPrompt, searchPalette } from '~/server/utils/dashboard-menu'
import { planFeature, planUpgradeDestination, planUpgradeLabel } from '~/shared/offers'
import { WEEKDAYS } from '~/shared/reservation-hours'
import type { CatalogRow, CatalogScreen, CatalogScreenDocument } from '~/shared/catalog-screen'
import { catalogFilterLink } from '~/shared/catalog-routes'
import { ACCOUNT_ACTIVITY_FILTERS, ACCOUNT_ACTIVITY_PATH, accountActivityPath, type AccountActivityFilter, type AccountActivityItem } from '~/shared/account-activity'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { paymentMoney, paymentRows, paymentStateLabel, purchaseStateLabel } from '~/shared/payment-display'
import { pickupOrderStatus } from '~/shared/goods'
import { platformText } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'
import { cloudflareEnv } from '~/server/utils/api-response'
import { createAuth } from '~/server/utils/auth'
import type { AccountPane, AccountSession } from '~/server/utils/dashboard-context'
import { addLocalDays, formatCalendarDate, formatTime, formatTimestamp, isValidCalendarDate, localDateAt, localDateTimeToInstant, timezoneLabel } from '~/utils/timezone'
import { TIMEZONE_OPTIONS } from '~/utils/timezone-options'
import { presentProductSql, type BatchQuery } from '~/server/db'
import { bookingAssignedMemberSql } from '~/server/utils/provider-allocation'
import { prepareNotificationBounce, prepareNotificationCategoryLabels, prepareNotificationPreferences } from '~/server/domain/notification-preferences'
import { prepareBuyerActivities, prepareBuyerPayments } from '~/server/domain/payments/buyer'
import { isMandatoryEmailCategory, isNotificationCategory, NOTIFICATION_CATEGORIES, NOTIFICATION_CATEGORY_ICONS, type NotificationCategorySetting } from '~/shared/notification-categories'
import { prepareBuyerMemberships } from '~/server/domain/memberships'
import { prepareAccountAgreementSign, prepareAccountBookingScreen } from '~/server/utils/account-booking-screen'
import type { AgreementScreen } from '~/shared/booking-agreement-screen'
import { preparePurchaseDetails, type DashboardBookingDetails } from '~/server/utils/dashboard-booking-details'
import { prepareAccountWorkspaces } from '~/server/utils/account-workspaces'
import { prepareMemberCalendarConflicts, prepareMemberSchedulingSettings } from '~/server/domain/member-scheduling'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { assertRoleAllows, roleAllows } from '~/server/utils/member-access'
import { prepareActiveOnboardingDraft } from '~/server/utils/onboarding-drafts'
import { prepareOnboardingScreen } from '~/server/utils/onboarding-screen'
import { WEBSITE_ONBOARDING_CREATE_ACTION, WEBSITE_ONBOARDING_RESUME_ACTION } from '~/shared/onboarding-flow'
import { formatPhone } from '~/utils/phone'
import { validatedInternalPath } from '~/shared/auth/return-target'
import { isNewSalePlan } from '~/shared/billing-model'
import { organizationRoleLabel, roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { personalWorkspace } from '~/server/utils/workspace-description'
import { finishCatalogDocument } from '~/server/utils/catalog-document'
import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'

/** Where the account settings open their personal information, beside them on a wide screen. */
const ACCOUNT_PERSONAL_PATH = `${ACCOUNT_SETTINGS_DESTINATION.to}/personal`

function accountText(locale: string) {
  return (key: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${key}`, values)
}

/** The row an availability screen opens beside it on a wide screen, as a suffix of its path: the hours open their timezone. Its menu opens nothing,
 * so Hours, Time off, the public profile and Google Calendar stay in reach at every width, as a workspace's Availability. */
export function availabilityOpens(section?: string, concern?: string) {
  return section === 'hours' && !concern ? '/hours/timezone' : undefined
}

export function accountAvailabilityScreen(
  path: string, context: NonNullable<CatalogScreenDocument['availability_context']>,
  organization: { slug: string; name: string; canManageBilling: boolean; own: boolean; profile?: CatalogRow }, locale: string, section?: string, concern?: string, calendarReturn?: string,
  reference: (path: string, calendarReturn?: string) => CatalogRow['document'] = accountScreenReference,
): CatalogScreenDocument {
  const t = accountText(locale)
  type ScheduleControl = NonNullable<CatalogScreenDocument['schedule_control']>
  const schedule = context.scheduling
  const document: CatalogScreenDocument = { title: platformText(locale, 'cms_metadata.account.profile_availability'), presentation: dashboardPresentation, availability_context: context, fields: [], rows: [] }
  const destination = (suffix: string) => path + suffix + (calendarReturn ? '?' + new URLSearchParams({ calendar_return: calendarReturn }) : '')
  const row = (id: string, label: string, to: string, summary?: string, icon?: string, symbol?: string, group?: string): CatalogRow => ({
    id, label, summary, icon, symbol, group, to: destination(to), document: reference(path + to, calendarReturn),
  })
  const profileLabels = { name: t('name'), photo: t('photo'), bio: t('about_you'), published: t('publish_profile') } as const
  const week = [1, 2, 3, 4, 5, 6, 0].map(weekday => {
    const id = WEEKDAYS[weekday]!
    return { weekday, id, label: t(id) }
  })
  // A day's hours as the week reads them: its ranges in the reader's clock, or unavailable once any week is saved.
  const dayHours = (weekday: number) => schedule?.weekly
    ? schedule.weekly.filter(slot => slot.weekday === weekday).map(slot => `${formatTime(slot.start, locale)} – ${formatTime(slot.end, locale)}`).join(', ') || t('unavailable') : t('not_set')
  if (!section) {
    return { ...document, back_to: calendarReturn,
      groups: [{ id: 'availability', label: t('availability') }, { id: 'profile', label: t('account_profile') }, { id: 'connect', label: t('calendar') }],
      rows: [
        // The week is read where the profile is reviewed, as each day's hours under the time zone it is kept in.
        { ...row('hours', t('hours'), '/hours', schedule?.timezone ? timezoneLabel(schedule.timezone) : t('not_set'), 'i-lucide-clock', 'clock', 'availability'),
          ...(schedule?.weekly ? { lines: week.map(day => `${day.label} · ${dayHours(day.weekday)}`) } : {}) },
        row('time-off', t('time_off'), '/time-off', schedule?.time_off ? t('account_time_off_dates', { count: schedule.time_off.length }) : t('not_set'), 'i-lucide-calendar-off', 'calendar.badge.minus', 'availability'),
        row('profile', t('public_profile'), '/profile', !schedule ? t('not_set') : schedule.public_approved ? t('published') : t('not_published'), 'i-lucide-contact-round', 'person.crop.rectangle', 'profile'),
        row('google-calendar', t('google_calendar_sync'), '/google-calendar', schedule?.calendar_account_id ? t('connected') : t('not_connected'), 'i-logos-google-calendar', 'calendar.badge.clock', 'connect'),
      ],
    }
  }
  if (section === 'hours' && !concern) {
    return { ...document, title: t('hours'), auto_open: destination(availabilityOpens(section)!), rows: [
      row('timezone', t('timezone'), '/hours/timezone', schedule?.timezone ? timezoneLabel(schedule.timezone) : t('not_set'), 'i-lucide-globe-2', 'globe'),
      ...week.map(day => row(day.id, day.label, `/hours/${day.id}`, dayHours(day.weekday))),
    ] }
  }
  if (section === 'profile' && !concern) {
    return { ...document, title: t('public_profile'),
      cards: organization.profile ? [{ ...organization.profile, label: schedule?.public_name || organization.profile.label, image: schedule?.public_photo_url || organization.profile.image }] : [],
      header_actions: [{ id: 'edit', label: t('edit'), to: destination('/profile/edit'), document: reference(path + '/profile/edit', calendarReturn) }],
      rows: [
        ...(organization.own && !schedule?.public_bio && !schedule?.public_photo_url && !organization.profile?.image ? [{ id: 'complete-profile', label: t('introduce_yourself'), to: destination('/profile/edit'), document: reference(path + '/profile/edit', calendarReturn) }] : []),
        ...(organization.profile?.badge ? [{ id: 'verification', label: organization.profile.badge.label, icon: 'i-lucide-shield-check' }] : []),
        ...(schedule?.public_bio ? [{ id: 'biography', label: schedule.public_bio, paragraph: true as const, clamp: { lines: 4, more: t('read_more') } }] : []),
      ],
    }
  }
  const base = `/api/organizations/${encodeURIComponent(context.organization_id)}/members/${encodeURIComponent(context.member_id)}`
  const timezoneWarning = t('choose_your_timezone_in_hours_first')
  const common = { retry: t('retry'), load_saved: t('load_saved_hours'), timezone_required: timezoneWarning, not_set: t('not_set'), different_account: t('that_is_a_different_google_account_reconnect_using_the_account_already_selected') }
  const control = (title: string, kind: ScheduleControl['kind'], labels: Record<string, string>, options: Omit<Partial<ScheduleControl>, 'labels'> = {}): CatalogScreenDocument => ({
    ...document, title, device_control: 'member_schedule', schedule_control: {
      kind, labels: { ...common, ...labels }, save_label: t('save'), cancel_label: t('cancel'), scheduling_path: `${base}/scheduling`, ...options,
    },
  })
  if (section === 'hours' && concern === 'timezone') return control(t('timezone'), 'timezone', { input: t('timezone'), search: platformText(locale, 'booking.search_timezones') }, {
    lead: schedule?.timezone ? undefined : t('account_set_timezone_before_working_hours_and_time_off'),
    options: [...new Set([...(schedule?.timezone ? [schedule.timezone] : []), ...TIMEZONE_OPTIONS])].map(value => ({ value, label: `${timezoneLabel(value)} (${value})` })),
  })
  if (section === 'hours') {
    const day = week.find(day => day.id === concern)
    if (day) return control(day.label, 'weekly', { available: t('available'), start: t('starts_at'), end: t('ends_at'), add: t('add_hours'), remove: t('remove_hours') }, {
      weekday: day.weekday, default_start: '09:00', default_end: '17:00', lead: schedule?.timezone ? undefined : t('account_set_timezone_before_working_hours'),
    })
  }
  if (section === 'time-off') {
    const timezone = schedule?.timezone
    const date = timezone ? addLocalDays(localDateAt(new Date(), timezone), 1) : undefined
    return control(t('time_off'), 'time_off', { start: t('starts'), end: t('ends'), time: t('time'), add: t('add_time_off'), remove: t('remove') }, {
      lead: timezone ? undefined : t('choose_your_timezone_in_hours_before_adding_time_off'),
      ...(date && timezone ? {
        today: localDateAt(new Date(), timezone),
        default_start: localDateTimeToInstant(date, '09:00', timezone).toISOString(),
        default_end: localDateTimeToInstant(date, '17:00', timezone).toISOString(),
      } : {}),
    })
  }
  if (section === 'profile') {
    const lead = t('account_profile_approval_after_edit')
    const accountName = organization.profile?.label ? { account_name: organization.profile.label } : {}
    if (concern === 'edit') return control(t('public_profile'), 'profile', {
      name: profileLabels.name, bio: profileLabels.bio, photo: profileLabels.photo, published: profileLabels.published,
      use_account: t('use_your_account_photo'), add: t('add_a_photo'), remove: t('remove_photo'),
      unavailable: t('this_device_cannot_choose_a_file_here'), failed: t('the_photo_could_not_be_uploaded'), not_ready: t('this_photo_is_not_ready_yet'),
    }, { ...accountName, account_photo: organization.own ? true : undefined, media_upload: {
      path: `/api/editor/organizations/${encodeURIComponent(context.organization_id)}/media/upload`, ...uploadLimit(locale, MAX_IMAGE_BYTES),
    } })
    if (concern === 'name' || concern === 'bio') return control(profileLabels[concern], concern, {
      input: profileLabels[concern],
      characters_available: platformText(locale, 'cms.value_1_characters_available', { value_1: '{value_1}' }),
      too_long: platformText(locale, 'cms.text_is_too_long'),
    }, { ...concern === 'name' ? { ...accountName, lead } : {}, max_length: concern === 'name' ? 100 : 2000 })
    if (concern === 'photo') return { ...control(profileLabels.photo, 'photo', {
      use_account: t('use_your_account_photo'), choose: t('select_profile_photo'), change: t('change_photo'), add: t('add_a_photo'), remove: t('remove_photo'),
      unavailable: platformText(locale, 'cms.this_device_cannot_choose_a_file_here'),
      failed: platformText(locale, 'cms.the_photo_could_not_be_uploaded'),
      not_ready: platformText(locale, 'cms.this_photo_is_not_ready_yet'),
    }, { lead, ...organization.own ? { account_photo: true } : { media_upload: {
      path: `/api/editor/organizations/${encodeURIComponent(context.organization_id)}/media/upload`, ...uploadLimit(locale, MAX_IMAGE_BYTES),
    } } }), image_size: 64 }
    if (concern === 'published' && context.can_manage) return control(profileLabels.published, 'published', { input: profileLabels.published }, {
      lead: platformText(locale, 'cms.publish_this_name_photo_and_bio_on_the_offerings_you_host'),
    })
  }
  if (section === 'google-calendar') return control(t('google_calendar_sync'), 'google_calendar', {
    provider: t('google_calendar'), linked: t('connected'), reconnect: t('reconnect_google_calendar'), connect: t('connect_google_calendar'),
    failure: t('google_calendar_could_not_be_updated'),
    enabled: t('check_my_calendar_for_conflicts'),
    enabled_detail: t('clients_can_t_book_you_when_google_calendar_shows_you_busy_only'),
    timezone_required: t('choose_your_timezone_in_hours_before_connecting_google_calendar'),
    locked: t('account_calendar_not_in_plan'),
    billing: planUpgradeLabel(planFeature('calendar_sync').plan, locale),
    locked_detail: t('an_owner_of_value_1_can_turn_this_on_from_plan_and', { value_1: organization.name }),
  }, {
    lead: t('busy_on_your_calendar_booked_out_on_your_website'),
    calendar_path: `${base}/calendar`, authorization_path: `/api/dashboard/connection-authorization?${new URLSearchParams({ org: organization.slug })}`,
    ...(organization.canManageBilling ? { billing_to: planUpgradeDestination(`/dashboard/${encodeURIComponent(organization.slug)}`, planFeature('calendar_sync').plan) } : {}),
  })
  throw new HTTPError({ statusCode: 404, message: t('account_availability_field_unavailable') })
}

/** The host's identity and the reviews of the offerings they look after, in the screen's existing batch. */
export function memberProfilePlan(organization: string | { sql: string }, member: string | { sql: string; params?: unknown[] }, locale: string) {
  const t = accountText(locale)
  const query: BatchQuery = { query: `SELECT u.name, u.image, u.emailVerified AS email_verified, COUNT(r.id) AS review_count, AVG(r.rating) AS rating,
    (SELECT MIN(k.starts_at) FROM bookings k JOIN product_booking_configs c ON c.organization_id = k.organization_id AND c.product_id = k.product_id
      JOIN products p ON p.organization_id = k.organization_id AND p.id = k.product_id
      WHERE ${bookingAssignedMemberSql('k', 'c.assigned_member_id', 'p.kind')} = m.id AND k.organization_id = m.organizationId AND k.status = 'confirmed' AND julianday(k.starts_at) <= julianday('now') AND ${presentProductSql('p')}) AS first_hosted_at
    FROM member m JOIN user u ON u.id = m.userId
    LEFT JOIN product_booking_configs b ON b.organization_id = m.organizationId AND b.assigned_member_id = m.id AND EXISTS (SELECT 1 FROM products p WHERE p.id = b.product_id AND p.organization_id = b.organization_id AND ${presentProductSql('p')})
    LEFT JOIN reviews r ON r.organization_id = b.organization_id AND r.product_id = b.product_id AND r.status = 'approved'
    WHERE m.organizationId = ${typeof organization === 'string' ? '?' : organization.sql} AND m.id = ${typeof member === 'string' ? '?' : member.sql}
    GROUP BY m.id`, params: [...typeof organization === 'string' ? [organization] : [], ...typeof member === 'string' ? [member] : member.params ?? []] }
  return { query, read(result: D1Result): CatalogRow {
    const row = result.results[0] as { name: string; image: string | null; email_verified: number; review_count: number; rating: number | null; first_hosted_at: string | null } | undefined
    if (!row) throw new HTTPError({ statusCode: 404, message: t('account_availability_field_unavailable') })
    const first = row.first_hosted_at ? new Date(row.first_hosted_at) : null
    const now = new Date()
    const months = first ? (now.getUTCFullYear() - first.getUTCFullYear()) * 12 + now.getUTCMonth() - first.getUTCMonth() - (now.getUTCDate() < first.getUTCDate() ? 1 : 0) : 0
    const years = first ? now.getUTCFullYear() - first.getUTCFullYear() - (now.getUTCMonth() < first.getUTCMonth() || now.getUTCMonth() === first.getUTCMonth() && now.getUTCDate() < first.getUTCDate() ? 1 : 0) : null
    return { id: 'identity', label: row.name, image: row.image, avatar: true, card_style: 'offer', image_size: 96,
      badge: { label: `${t('email')} · ${row.email_verified ? t('verified') : t('not_verified')}`, tone: row.email_verified ? 'success' : 'neutral' },
      stat_card: { verified: Boolean(row.email_verified), figures: [
        ...(row.review_count > 0 && row.rating !== null ? [{ value: row.review_count.toLocaleString(locale), label: t('reviews') }, { value: row.rating.toLocaleString(locale, { maximumFractionDigits: 2 }), label: t('rating') }] : []),
        ...(years ? [{ value: years.toLocaleString(locale), label: t('years_hosting') }] : months >= 1 ? [{ value: months.toLocaleString(locale), label: t('months_hosting') }] : []),
      ] } }

  } }
}

const NOTIFICATION_SYMBOLS = {
  account_security: 'lock.shield', reservations_bookings: 'calendar.badge.checkmark', messages: 'bubble.left',
  tasks: 'checklist', reviews: 'star', review_requests: 'star.bubble', organization_and_billing: 'building.2',
  product_news: 'megaphone',
} as const
const PAYMENT_ART = '/images/empty-states/payments.webp'
const CHANNELS = ['email', 'whatsapp', 'push'] as const

/** The state a settings row previews, without restating the channel names twice. */
function describeNotificationSetting(setting: NotificationCategorySetting, locale = 'en'): string {
  const channels = ([['email', setting.email], ['whatsapp', setting.whatsapp], ['push', setting.push]] as const)
    .filter(([, enabled]) => enabled)
    .map(([channel]) => platformText(locale, `cms_metadata.notifications.channel_${channel}`))
  return channels.length ? new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(channels)
    : platformText(locale, 'cms_metadata.notifications.off')
}

/** The installed Better Auth adapter owns the session and linked account reads. */
export async function readLoginMethods(event: H3Event, current: string, timezone: string | undefined, includeProviders: boolean) {
  const locale = applicationLocale(event)
  const auth = createAuth(cloudflareEnv(event))
  try {
    const [sessions, linked_accounts] = await Promise.all([
      auth.api.listSessions({ headers: event.req.headers }),
      includeProviders ? auth.api.listUserAccounts({ headers: event.req.headers }) : null,
    ])
    const devices: CatalogScreen = {
      title: platformText(locale, 'cms.device_history'), fields: [],
      rows: sessions.map(item => ({ ...item, current: item.token === current }))
        .sort((a, b) => Number(b.current) - Number(a.current) || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
        .map(item => {
          const at = new Date(item.updatedAt).toISOString()
          return { id: item.id, label: describeDevice(item.userAgent, locale),
            // Released iPhone builds, which send their time zone, show the summary; the web says which session is this one on its own line.
            ...(timezone ? { summary: item.current ? platformText(locale, 'cms.current_session') : formatTimestamp(at, locale, timezone) } : { local_timestamp: { at, locale } }),
            lines: timezone && item.current ? [[item.ipAddress, formatTimestamp(at, locale, timezone)].filter(Boolean).join(' · ')]
              : [item.ipAddress, !timezone && item.current ? platformText(locale, 'cms.current_session') : null].filter((line): line is string => Boolean(line)),
            ...(item.current ? {} : { query: { token: item.token } }) }
        }),
    }
    return { linked_accounts, devices }
  } catch (error) {
    if (!isAPIError(error)) throw error
    throw new HTTPError({
      statusCode: error.statusCode,
      message: error.body?.code === 'SESSION_NOT_FRESH' ? platformText(locale, 'cms.sign_in_again_to_view_your_sign_in_methods_and_device_history') : error.message,
      data: error.body, cause: error,
    })
  }
}

async function readLoginScreen(event: H3Event, session: AccountSession): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = accountText(locale)
  const { email, emailVerified } = session.user
  const groups = [{ id: 'login', label: t('login') }, { id: 'devices', label: t('device_history') }, { id: 'delete', label: t('delete_account') }]
  const rows: CatalogRow[] = [
    { id: 'email', group: 'login', label: t('email'), summary: email, summary_style: 'email', lines: [emailVerified ? t('verified') : t('not_verified')] },
    { id: 'password', group: 'login', label: t('password'), summary: t('sent_to_your_email_as_a_reset_link'),
      action: { kind: 'request_password_reset', label: t('update'), to: '/forgot-password', email, notice: t('account_password_reset_check_email') } },
  ]
  const screen = { title: platformText(locale, 'cms.login_security'), presentation: dashboardPresentation, rows, fields: [], groups }
  let methods: Awaited<ReturnType<typeof readLoginMethods>>
  try {
    methods = await readLoginMethods(event, session.session.token, undefined, true)
  } catch (error) {
    if (!(error instanceof HTTPError) || error.data?.code !== 'SESSION_NOT_FRESH') throw error
    const label = t('sign_in_again')
    rows.push({ id: 'sign-in-again', group: 'devices', label, summary: error.message,
      action: { kind: 'reauthenticate', label, return_path: ACCOUNT_LOGIN_PATH } })
    return screen
  }
  const providers = new Set(methods.linked_accounts?.map(account => account.providerId))
  for (const provider of [{ id: 'google', label: 'Google', symbol: 'g.circle' }, { id: 'apple', label: 'Apple', symbol: 'apple.logo' }] as const) {
    const connected = providers.has(provider.id)
    rows.push({ id: provider.id, group: 'login', label: provider.label, symbol: provider.symbol, summary: connected ? t('connected') : t('not_connected'),
      ...(connected ? {} : { action: { kind: 'link_login_provider', label: t('connect_value_1', { value_1: provider.label }), provider: provider.id, return_path: ACCOUNT_LOGIN_PATH } }) })
  }
  for (const { query, ...device } of methods.devices.rows) {
    rows.push({ ...device, group: 'devices', ...(query?.token
      ? { action: { kind: 'revoke_login_session', label: t('account_log_out_device'), token: query.token } }
      : {}) })
  }
  const linkedApple = providers.has('apple')
  rows.push({ id: 'delete', group: 'delete', label: t('delete_account'),
    action: { kind: 'delete_account', label: t('delete_account'),
      confirmation: t('account_delete_confirmation'),
      confirmation_label: t('type_delete_to_confirm'), confirmation_value: 'DELETE', cancel_label: t('cancel'),
      requires_password: providers.has('credential'), password_label: t('password'), linked_apple: linkedApple,
      ...(linkedApple ? { apple_help: { label: t('account_manage_sign_in_with_apple'), to: 'https://support.apple.com/en-us/102571' } } : {}) },
  })
  return screen
}

function activityUpcoming(item: AccountActivityItem, now: Date) {
  if (item.ongoing_rent) return true
  if (!item.ends_at || !item.timezone) throw new Error('A visit must have an end and timezone')
  if (!isValidCalendarDate(item.ends_at)) return Date.parse(item.ends_at) > now.getTime()
  return item.ends_at >= localDateAt(now, item.timezone)
}

function accountActivityScreen(activities: AccountActivityItem[], range: AccountActivityFilter, now: Date, locale: string): CatalogScreenDocument {
  const visits = activities.filter(item => item.kind !== 'payment')
  const selected = visits.filter(item => range === 'cancelled' ? item.status === 'cancelled'
    : item.status !== 'cancelled' && activityUpcoming(item, now) === (range === 'upcoming'))
  const direction = range === 'upcoming' ? 1 : -1
  selected.sort((a, b) => direction * (Date.parse(a.starts_at!) - Date.parse(b.starts_at!)))
  const row = (item: AccountActivityItem, group: string): CatalogRow => {
    // A purchase from a business since deleted has no zone of its own: its date is the reader's.
    const date = !item.timezone ? null : item.starts_at
      ? isValidCalendarDate(item.starts_at) ? formatCalendarDate(item.starts_at, locale) : formatTimestamp(item.starts_at, locale, item.timezone)
      : formatTimestamp(item.created_at, locale, item.timezone, { dateStyle: 'medium' })
    const status = item.kind === 'payment' ? paymentStateLabel({
      captured_amount: item.status === 'captured' || item.status === 'refunded' ? 1 : 0,
      refunded_amount: item.status === 'refunded' ? 1 : 0,
    }, locale) : undefined
    return {
      id: `${item.kind}-${item.id}`, group, label: item.title, ...(date === null ? { local_timestamp: { at: item.created_at, locale } } : {}), lines: [date, item.organization_name, range === 'cancelled' ? platformText(locale, 'cms.cancelled') : status].filter((line): line is string => Boolean(line)),
      image: item.image_url, image_fit: 'cover', icon: item.kind === 'payment' ? 'i-lucide-receipt' : 'i-lucide-calendar-days',
      symbol: item.kind === 'payment' ? 'receipt' : 'calendar',
      to: accountActivityPath(item.kind, item.id, range), native: 'account-record',
      query: item.kind === 'payment' ? { payment_id: item.id } : item.conversation_id
        ? { conversation_id: item.conversation_id } : { booking_id: item.booking_id! },
    }
  }
  return {
    title: platformText(locale, range === 'past' ? 'cms.past_activity' : range === 'cancelled' ? 'cms.cancelled' : 'cms.upcoming'),
    filter_label: platformText(locale, 'cms.bookings_4e5f81'), active_filter: range,
    filters: ACCOUNT_ACTIVITY_FILTERS.map(filter => ({ ...filter, label: platformText(locale, `cms.${filter.value}`), document: accountScreenReference(filter.to) })),
    presentation: dashboardPresentation, image_size: 96, fields: [], row_style: 'cards',
    empty_illustration: '/images/empty-states/calendar.webp', empty_image_size: 112,
    empty_title: platformText(locale, range === 'past' ? 'cms.no_past_activity_yet' : range === 'cancelled' ? 'cms.no_cancelled_visits' : 'cms.no_upcoming_bookings'),
    groups: range === 'past' ? [{ id: 'visits', label: platformText(locale, 'cms.past') }, { id: 'purchases', label: platformText(locale, 'cms.purchases') }] : undefined,
    rows: [
      ...selected.map(item => row(item, 'visits')),
      ...(range === 'past' ? activities.filter(item => item.kind === 'payment').map(item => row(item, 'purchases')) : []),
    ],
  }
}

function accountPurchaseScreen(record: DashboardBookingDetails, locale: string): CatalogScreenDocument {
  const receipt = record.payments?.[0]
  if (!receipt) throw new Error('Purchase document requires its payment')
  const { payment, refunds } = receipt
  const date = formatTimestamp(record.created_at, locale, record.timezone)
  const voucher = record.order?.gift_voucher ?? null
  const pickup = record.order ? pickupOrderStatus(record.order) : null
  const pickupStatus = pickup ? platformText(locale, pickup) : null
  const rows: CatalogRow[] = [{
    id: 'purchase', group: 'purchase', label: record.name, image: record.resource_photo_urls[0], image_fit: 'cover',
    icon: 'i-lucide-receipt', symbol: 'receipt',
    lines: [record.organization_name, platformText(locale, payment.captured_amount > 0 || voucher ? 'cms_metadata.account.paid_on' : 'cms.account_purchase_created_on', { date })],
  }]
  if (record.guest_name) rows.push({ id: 'buyer', group: 'purchase', label: platformText(locale, 'cms.buyer'), summary: record.guest_name })
  if (record.contact_phone) rows.push({ id: 'call', group: 'purchase', label: platformText(locale, 'cms.account_call_host'), icon: 'i-lucide-phone',
    symbol: 'phone', external_url: `tel:${record.contact_phone}` })
  if (pickupStatus) rows.push({ id: 'pickup', group: 'purchase', label: platformText(locale, 'shop.pickup'),
    summary: `${record.location_title} · ${pickupStatus}` })
  if (voucher) rows.push({ id: 'gift_voucher', group: 'payment', label: platformText(locale, 'gift_vouchers.paid_by_voucher'), value: paymentMoney(voucher.paid, payment.currency, locale), value_align: 'end' },
    ...(voucher.refunded ? [{ id: 'gift_voucher_returned', group: 'payment', label: platformText(locale, 'gift_vouchers.returned'), value: paymentMoney(voucher.refunded, payment.currency, locale), value_align: 'end' as const }] : []))
  if (payment.amount > 0) rows.push(...paymentRows({ payment, refunds }, locale, record.timezone, { group: 'payment', own: true }))
  return {
    title: purchaseStateLabel(payment, voucher, locale), presentation: dashboardPresentation, fields: [], rows,
    image_size: 96, groups: [{ id: 'purchase', label: platformText(locale, 'cms_metadata.stay.purchase') }, { id: 'payment', label: platformText(locale, 'cms.payment_info') }],
  }
}

function prepareAccountScreen(event: H3Event, env: ReturnType<typeof cloudflareEnv>, view: AccountScreenView, user: string | BatchQuery, includeMemberships: boolean, params: URLSearchParams) {
  const locale = applicationLocale(event)
  const text = accountText(locale)
  if (view === 'account') {
    const preferences = prepareNotificationPreferences(user)
    const member = typeof user === 'string' ? { query: '?', params: [user] } : user
    return {
      opens: ACCOUNT_PERSONAL_PATH,
      queries: [preferences.query, { query: `SELECT organizationId AS id FROM member WHERE userId = ${member.query}`, params: member.params }],
      async read(session: AccountSession, [settings, memberships]: D1Result[]): Promise<CatalogScreenDocument> {
        const organizations = memberships!.results as { id: string }[]
        const activeId = session.session.activeOrganizationId
        const user = session.user as typeof session.user & { phoneNumber?: string | null }
        const rows = accountRows({ name: user.name || null, phoneNumber: user.phoneNumber ?? null, email: user.email,
          notifications: Object.values(preferences.read(settings!)), organizations: organizations.length,
          selectedOrganizationId: activeId && organizations.some(({ id }) => id === activeId) ? activeId : null }, locale)
        return { title: platformText(locale, 'cms_metadata.menu.account'), presentation: dashboardPresentation,
          auto_open: ACCOUNT_PERSONAL_PATH, fields: [], rows }
      },
    }
  }
  if (view === 'account-menu') {
    const activity = prepareBuyerActivities(user)
    const draft = prepareActiveOnboardingDraft(user, true)
    const member = typeof user === 'string' ? { query: '?', params: [user] } : user
    const organizations = { query: `SELECT o.id, o.name, o.slug, o.vertical, m.role FROM member m
      JOIN organization o ON o.id = m.organizationId WHERE m.userId = ${member.query} ORDER BY o.name LIMIT 2`, params: member.params }
    return {
      queries: [organizations, draft.query, ...activity.queries],
      async read(_session: AccountSession, [members, pendingDraft, ...activityResults]: D1Result[]): Promise<CatalogScreenDocument> {
        const workspaces = members!.results as Array<{ id: string; name: string; slug: string; vertical: string | null; role: string }>
        const organization = workspaces[0]
        const onboarding = workspaces.length === 0 && draft.read(pendingDraft!) ? WEBSITE_ONBOARDING_RESUME_ACTION : WEBSITE_ONBOARDING_CREATE_ACTION
        const rows: CatalogRow[] = [{ id: 'account', ...ACCOUNT_SETTINGS_DESTINATION, label: platformText(locale, 'cms_metadata.menu.account'), screen: true, native: 'account' }]
        if (workspaces.length > 1) {
          rows.push({ id: 'switch-organization', label: platformText(locale, 'cms_metadata.menu.switch_organization'), icon: 'i-lucide-repeat-2', symbol: 'arrow.left.arrow.right',
            to: `${ACCOUNT_MENU_PATH}/organizations`, native: 'account-organizations', document: accountScreenReference(ACCOUNT_WORKSPACE_PICKER.to) })
        } else if (organization) {
          const label = platformText(locale, 'cms_metadata.menu.switch_to', { name: organization.name })
          const to = `/dashboard/${encodeURIComponent(organization.slug)}`
          rows.push({ id: 'switch-organization', label, icon: 'i-lucide-repeat-2', symbol: 'arrow.left.arrow.right',
            action: { kind: 'switch_workspace', label, organization_id: organization.id, to } })
        } else {
          rows.push({ id: 'website-setup', label: text(onboarding === WEBSITE_ONBOARDING_RESUME_ACTION ? 'account_continue_website_setup' : 'account_set_up_website'),
            icon: onboarding === WEBSITE_ONBOARDING_RESUME_ACTION ? 'i-lucide-arrow-right' : 'i-lucide-plus',
            symbol: onboarding === WEBSITE_ONBOARDING_RESUME_ACTION ? 'arrow.right' : 'plus',
            to: `${onboarding.to}?${new URLSearchParams({ returnTo: ACCOUNT_MENU_PATH })}`, native: 'website-onboarding' })
        }
        rows.push(accountSignOutRow(locale))
        const now = new Date()
        const photos = activity.read(activityResults).activities.flatMap(item => (
          item.image_url && (item.kind === 'payment' || item.status === 'cancelled' || !activityUpcoming(item, now)) ? [item.image_url] : []
        ))
        return { title: platformText(locale, 'cms_metadata.workspace.menu'), presentation: dashboardPresentation, fields: [], rows, card_image_size: 48, install_prompt: menuInstallPrompt(locale), palette: searchPalette(locale, undefined, [accountScreenReference(ACCOUNT_SETTINGS_DESTINATION.to)!.endpoint]),
          cards: [
            { id: 'past-activity', label: text('past_activity'), summary: text('visits_and_purchases'), to: ACCOUNT_ACTIVITY_PATH,
              icon: 'i-lucide-history', symbol: 'clock.arrow.circlepath', screen: true, image: '/images/empty-states/collections.webp', image_fit: 'contain', photos, native: 'account-activity' },
            { id: 'payments', label: platformText(locale, 'cms_metadata.account.payments'), summary: text('payments_and_refunds'), to: `${ACCOUNT_SETTINGS_DESTINATION.to}/payments`,
              icon: 'i-lucide-credit-card', symbol: 'creditcard', image: PAYMENT_ART, image_fit: 'contain', screen: true, native: 'account-payments' },
          ] }
      },
    }
  }
  if (view.startsWith('purchase:')) {
    const purchase = preparePurchaseDetails(env, { buyerUserId: user }, view.slice('purchase:'.length))
    return { queries: purchase.queries, async read(_session: AccountSession, results: D1Result[]): Promise<CatalogScreenDocument> {
      return accountPurchaseScreen(await purchase.read(results), locale)
    } }
  }
  if (view.startsWith('booking:')) {
    const booking = prepareAccountBookingScreen(event, user, view.slice('booking:'.length))
    return { queries: booking.queries, read: (session: AccountSession, results: D1Result[]) => booking.read(session.user, results) }
  }
  if (view.startsWith('activity:')) {
    const activity = prepareBuyerActivities(user)
    const range = view.slice('activity:'.length) as AccountActivityFilter
    return { queries: activity.queries, async read(_session: AccountSession, results: D1Result[]): Promise<CatalogScreenDocument> {
      return accountActivityScreen(activity.read(results).activities, range, new Date(), locale)
    } }
  }
  if (view === 'account-availability-workspaces') {
    const plan = prepareAccountWorkspaces(event, user, { activeOnly: false, actions: false })
    return { queries: plan.queries, async read(_session: AccountSession, results: D1Result[]): Promise<CatalogScreenDocument> {
      const { organizations } = await plan.read(results)
      const eligible = await Promise.all(organizations.map(organization => roleAllows({
        organizationId: organization.id, role: organization.role, permissions: { scheduling: ['own'] },
      })))
      return {
        title: platformText(locale, 'cms_metadata.account.profile_availability'), presentation: dashboardPresentation, fields: [], image_size: 48,
        empty_title: text(organizations.length ? 'account_no_workspaces_allow_editing_availability' : 'account_join_workspace_to_set_availability'), empty_illustration: '/images/empty-states/calendar.webp', empty_image_size: 112,
        rows: organizations.filter((_, index) => eligible[index]).map((organization): CatalogRow => ({
          id: organization.id, label: organization.name, image: organization.image_url, image_fit: 'contain', avatar: true,
          to: accountAvailabilityPath(organization.id), native: 'account-profile',
          query: { organization_id: organization.id, member_id: organization.member_id },
        })),
      }
    } }
  }
  if (view.startsWith('availability:')) {
    const [organizationId, section, concern] = view.slice('availability:'.length).split('/') as [string, string?, string?]
    const viewer = typeof user === 'string' ? { query: '?', params: [user] } : user
    const membership = {
      query: `SELECT m.id, m.role, o.slug, o.name FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.organizationId = ? AND m.userId = ${viewer.query}`,
      params: [organizationId, ...viewer.params ?? []],
    }
    const target = { query: `(SELECT id FROM (${membership.query}))`, params: membership.params }
    const settings = prepareMemberSchedulingSettings(organizationId, target)
    const profile = section === 'profile' ? memberProfilePlan(organizationId, { sql: target.query, params: target.params }, locale) : null
    const conflicts = section === 'google-calendar' ? prepareMemberCalendarConflicts(organizationId, target) : null
    const plan = prepareOrganizationPlan(organizationId)
    const opened = availabilityOpens(section, concern)
    return {
      // A screen opened from a calendar returns there, which its member's workspace decides once read; only one that doesn't is planned ahead.
      ...opened && !params.get('calendar_return') ? { opens: accountAvailabilityPath(organizationId) + opened } : {},
      queries: [membership, settings.query,
        { query: `${plan.query.query} AND EXISTS (${membership.query})`, params: [...plan.query.params, ...membership.params] },
        ...(conflicts ? [conflicts.query] : []), ...(profile ? [profile.query] : [])],
      async read(_session: AccountSession, [memberResult, scheduleResult, subscription, candidates]: D1Result[]): Promise<CatalogScreenDocument> {
        const member = memberResult!.results[0] as { id: string; role: string; slug: string; name: string } | undefined
        if (!member) throw new HTTPError({ statusCode: 404, message: text('you_are_not_a_member_of_this_organization'), data: { code: 'ORGANIZATION_NOT_FOUND' } })
        event.context.dashboardWorkspaceSlug = member.slug
        await assertRoleAllows({ organizationId, role: member.role, permissions: { scheduling: ['own'] } })
        const canManage = await roleAllows({ organizationId, role: member.role, permissions: { members: ['update'] } })
        const schedule = settings.read(scheduleResult!)
        const calendarSync = getPlanEntitlements(plan.read(subscription!)).calendar_sync === true
        const path = accountAvailabilityPath(organizationId)
        const context = { organization_id: organizationId, member_id: member.id, can_manage: canManage, calendar_sync: calendarSync, scheduling: schedule }
        const canManageBilling = section === 'google-calendar' && await roleAllows({ organizationId, role: member.role, permissions: { billing: ['update'] } })
        const document = accountAvailabilityScreen(path, context, { slug: member.slug, name: member.name, canManageBilling, own: true, ...(profile ? { profile: profile.read(candidates!) } : {}) }, locale, section, concern, scopedAvailabilityReturn(params.get('calendar_return'), member.slug))
        if (!conflicts || !calendarSync || !schedule || schedule.calendar_status !== 'ready') return document
        if (!schedule.timezone) throw new HTTPError({ statusCode: 409, message: text('account_calendar_no_timezone') })
        const timezone = schedule.timezone
        const result = conflicts.read(schedule, candidates!)
        if (!result.calendar_conflict_count) return document
        return { ...document, groups: [{ id: 'conflicts', label: text('account_calendar_conflicts', { count: result.calendar_conflict_count }) }],
          rows: result.calendar_conflicts.map(conflict => ({
            id: conflict.session_id, group: 'conflicts',
            label: text('account_bookings_overlap_busy_time', { count: conflict.booking_count }),
            summary: `${formatTimestamp(conflict.starts_at, locale, timezone, { dateStyle: 'medium', timeStyle: 'short' })} – ${formatTimestamp(conflict.ends_at, locale, timezone, { timeStyle: 'short' })}`,
            icon: 'i-lucide-calendar-x', symbol: 'calendar.badge.exclamationmark',
          })),
        }
      },
    }
  }
  if (view === 'account-organizations') {
    const workspaces = prepareAccountWorkspaces(event, user, { activeOnly: false, actions: true })
    // What each business still needs set up, derived from the records its editors write, in the same batch as the list.
    const member = typeof user === 'string' ? { query: '?', params: [user] } : user
    const published = `FROM products p JOIN product_publications pp ON pp.product_id = p.id AND pp.organization_id = p.organization_id AND pp.published = 1
      WHERE p.organization_id = o.id AND p.kind = 'dish' AND p.active = 1`
    // Only a live restaurant's menu and payments are checked: no other business shows those issues.
    const restaurant = `o.vertical = 'restaurant' AND o.onboarding_status = 'active'`
    const setup = { query: `SELECT o.id, o.onboarding_status,
      CASE WHEN ${restaurant} THEN (SELECT COUNT(*) ${published}) ELSE 0 END AS dishes,
      CASE WHEN ${restaurant} THEN (SELECT COUNT(*) ${published} AND NOT EXISTS (SELECT 1 FROM product_variants v JOIN prices pr ON pr.product_variant_id = v.id AND pr.organization_id = v.organization_id AND pr.active = 1
        WHERE v.product_id = p.id AND v.organization_id = p.organization_id AND v.active = 1)) ELSE 0 END AS unpriced,
      CASE WHEN ${restaurant} AND ${roleMatchesSql('m.role', rolesAllowing({ payments: ['integration'] }))}
        THEN NOT EXISTS (SELECT 1 FROM stripe_connected_accounts s WHERE s.organization_id = o.id AND s.status = 'ready') ELSE 0 END AS payments_missing
      FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ${member.query}`, params: [...member.params ?? []] }
    return { queries: [...workspaces.queries, setup], async read(session: AccountSession, results: D1Result[]): Promise<CatalogScreenDocument> {
      const { organizations, website_setup_action } = await workspaces.read(results.slice(0, -1))
      const states = new Map((results.at(-1)!.results as { id: string; onboarding_status: string; dishes: number; unpriced: number; payments_missing: number }[]).map(row => [row.id, row]))
      const issues: CatalogRow[] = []
      for (const organization of organizations) {
        const state = states.get(organization.id)!
        const name = organization.name
        const menu = catalogFilterLink(organization.slug, 'menu').to
        const found = (kind: string, label: string, to: string) => issues.push({ id: `setup:${organization.id}:${kind}`, group: 'setup', label, to })
        if (state.onboarding_status !== 'active') found('website', text('setup_website', { name }), WEBSITE_ONBOARDING_RESUME_ACTION.to)
        else if (organization.vertical === 'restaurant') {
          const manages = organization.catalog_access === 'products'
          if (manages && !state.dishes) found('menu', text('setup_no_menu', { name }), `/dashboard/${encodeURIComponent(organization.slug)}/products/first-menu`)
          if (manages && state.unpriced) found('prices', text('setup_unpriced_dishes', { name, count: state.unpriced }), menu)
          if (state.dishes && state.payments_missing) {
            found('payments', text('setup_no_payments', { name }), `/dashboard/${encodeURIComponent(organization.slug)}/payments`)
          }
        }
      }
      const rows: CatalogRow[] = [...issues, ...organizations.map((organization): CatalogRow => {
        const to = organization.workspace.sections[0]!.to
        const removeTo = accountWorkspaceDeletionPath(organization.id)
        const removeDocument = accountScreenReference(removeTo)
        return {
          id: organization.id, group: 'organizations', label: organization.name,
          summary: `${organization.workspace.label} · ${organizationRoleLabel(organization.role, locale, organization.vertical)}`,
          image: organization.image_url, image_fit: 'contain', avatar: true,
          ...(session.session.activeOrganizationId === organization.id ? { icon: 'i-lucide-check', symbol: 'checkmark' } : {
            action: { kind: 'switch_workspace', label: organization.name, organization_id: organization.id, to },
          }),
          ...(organization.can_delete && removeDocument ? { remove: { label: text('delete_organization'), to: removeTo, document: removeDocument } } : {}),
        }
      })]
      const workspace = personalWorkspace(locale)
      const personal = workspace.sections[0]!
      rows.push(
        // Personal is drawn as a workspace beside the businesses: the account's own picture, and a check while it is the one open.
        { id: 'personal', group: 'other', label: workspace.label, image: session.user.image ?? null, image_fit: 'cover', avatar: true,
          ...(session.session.activeOrganizationId ? { action: { kind: 'switch_workspace', label: workspace.label, organization_id: null, to: personal.to } } : { icon: 'i-lucide-check', symbol: 'checkmark' }) },
        { id: 'join', group: 'other', label: text('account_join_with_invitation'), icon: 'i-lucide-mail-plus', symbol: 'envelope.badge',
          action: { kind: 'join_invitation', to: '/dashboard/account/invitations/{id}', label: text('account_join_with_invitation'), input_label: text('invitation_link'), submit_label: text('continue'),
            cancel_label: text('cancel'), error: text('account_valid_invitation_link') } },
      )
      return {
        title: platformText(locale, 'cms_metadata.account.organizations'), presentation: dashboardPresentation, fields: [], rows,
        groups: [{ id: 'setup', label: text('setup_needed') }, { id: 'organizations', label: text('account_your_organizations') }, { id: 'other', label: text('more_options') }],
        empty_group: 'organizations', empty_title: text('no_organizations_yet'), empty_illustration: '/images/empty-states/homes.webp',
        image_size: 48, empty_image_size: 112,
        ...(rows.some(row => row.remove) ? { edit_label: text('edit'), done_label: text('done') } : {}),
        ...(website_setup_action ? { primary_action: { id: 'website-setup', label: text(website_setup_action.kind === 'resume' ? 'account_continue_website_setup' : 'account_set_up_website'),
          icon: website_setup_action.kind === 'resume' ? 'i-lucide-arrow-right' : 'i-lucide-plus',
          symbol: website_setup_action.kind === 'resume' ? 'arrow.right' : 'plus',
          to: `${website_setup_action.to}?${new URLSearchParams({ returnTo: ACCOUNT_WORKSPACE_PICKER.to })}`, native: 'website-onboarding' } } : {}),
      }
    } }
  }
  if (view === 'choose-organization') {
    const plan = params.get('plan')
    if (plan !== null && !isNewSalePlan(plan)) throw new HTTPError({ statusCode: 400, message: text('unknown_checkout_plan'), data: { code: 'INVALID_QUERY', field: 'plan' } })
    const redirect = validatedInternalPath(params.get('redirect'))
    const workspaces = prepareAccountWorkspaces(event, user, { activeOnly: false, actions: false })
    return { queries: workspaces.queries, async read(_session: AccountSession, results: D1Result[]): Promise<CatalogScreenDocument> {
      const { organizations } = await workspaces.read(results)
      return {
        title: text('your_businesses'), presentation: dashboardPresentation, fields: [],
        groups: [{ id: 'organizations', label: '' }], image_size: 48, empty_group: 'organizations', empty_title: text('this_account_belongs_to_no_organization_yet'),
        empty_illustration: '/images/empty-states/homes.webp', empty_image_size: 112,
        rows: organizations.map((organization): CatalogRow => ({
          id: organization.id, group: 'organizations', label: organization.name, image: organization.image_url, image_fit: 'contain', avatar: true,
          action: { kind: 'enter_organization', label: organization.name, organization_id: organization.id, ...plan ? { plan } : {}, ...redirect ? { redirect } : {} },
        })),
      }
    } }
  }
  if (view === 'onboarding') {
    const setup = prepareOnboardingScreen(env, locale, user, params)
    return { queries: setup.queries, read: (session: AccountSession, results: D1Result[]) => setup.read(session.user.id, results) }
  }
  if (view.startsWith('workspace-delete:')) {
    const organizationId = view.slice('workspace-delete:'.length)
    const member = typeof user === 'string' ? { query: '?', params: [user] } : user
    return { queries: [{
      query: `SELECT o.name, o.slug, m.role FROM organization o JOIN member m ON m.organizationId = o.id
        WHERE o.id = ? AND m.userId = ${member.query}`, params: [organizationId, ...member.params ?? []],
    }], async read(_session: AccountSession, [membership]: D1Result[]): Promise<CatalogScreenDocument> {
      const target = membership!.results[0] as { name: string; slug: string; role: string } | undefined
      if (!target) throw new HTTPError({ statusCode: 404, message: text('you_are_not_a_member_of_this_organization'), data: { code: 'ORGANIZATION_NOT_FOUND' } })
      if (!await roleAllows({ organizationId, role: target.role, permissions: { organization: ['delete'] } })) {
        throw new HTTPError({ statusCode: 403, message: text('only_an_owner_can_delete_this_organization'), data: { code: 'ORGANIZATION_DELETE_FORBIDDEN', workspace_slug: target.slug } })
      }
      return { title: text('delete_organization'), presentation: dashboardPresentation, fields: [], rows: [{
        id: organizationId, label: target.name, icon: 'i-lucide-trash-2', symbol: 'trash',
        action: { kind: 'delete_workspace', label: text('delete_permanently'),
          confirmation: text('permanently_deletes_this_organization_its_site_locations_content_and_media_and_removes'),
          confirmation_label: text('type_delete_to_confirm'), confirmation_value: 'DELETE', cancel_label: text('cancel'),
          organization_id: organizationId, return_path: ACCOUNT_WORKSPACE_PICKER.to },
      }] }
    } }
  }
  if (view === 'account-login') return { queries: [], read: (session: AccountSession) => readLoginScreen(event, session) }
  if (view === 'account-personal') return { queries: [], async read(session: AccountSession): Promise<CatalogScreenDocument> {
    const user = session.user as typeof session.user & { phoneNumber?: string | null; phoneNumberVerified?: boolean }
    const phone = user.phoneNumber ?? ''
    return { title: text('personal_information'), presentation: dashboardPresentation, rows: [], image_size: 96, fields: [
      { key: 'image', kind: 'photo', label: text('photo'), value: user.image ?? '',
        edit: { kind: 'upload_avatar', label: text('edit'), cancel_label: text('cancel'), method: 'POST', path: '/api/user/avatar',
          field: 'file', ...uploadLimit(locale, ACCOUNT_AVATAR_MAX_BYTES),
          ...(user.image ? { remove: { label: text('remove_photo'), path: '/api/auth/update-user', field: 'image' } } : {}) } },
      { key: 'name', kind: 'text', label: text('display_name'), value: user.name, empty_label: text('not_provided'),
        edit: { kind: 'update_profile_name', label: user.name ? text('edit') : text('add'), cancel_label: text('cancel'), save_label: text('save'),
          method: 'POST', path: '/api/auth/update-user' } },
      { key: 'email', kind: 'text', label: text('email_address'), value: user.email, disabled: true },
      { key: 'phoneNumber', kind: 'phone', label: text('whatsapp_number'), value: phone, ...(phone ? { display_value: formatPhone(phone) } : {}),
        empty_label: text('not_provided'), hint: text('notifications_and_codes_are_sent_over_whatsapp'),
        ...(phone ? { badge: { label: user.phoneNumberVerified ? text('verified') : text('not_verified'), tone: user.phoneNumberVerified ? 'success' : 'neutral' } } : {}),
        edit: { kind: 'verify_phone_number', label: phone ? text('edit') : text('add'), cancel_label: text('cancel'), save_label: text('verify_and_save'),
          method: 'POST', path: '/api/auth/phone-number/send-otp',
          verify: { path: '/api/auth/phone-number/verify', title: text('enter_the_code'), detail: platformText(locale, 'cms.sent_to_value_1_on_whatsapp', { value_1: '{phone}' }),
            label: text('verify'), code_label: text('verification_code'), code_length: ACCOUNT_PHONE_OTP_LENGTH } } },
    ] }
  } }
  if (view === 'account-appearance') return { queries: [], async read(): Promise<CatalogScreenDocument> {
    return { title: platformText(locale, 'cms_metadata.account.appearance'), presentation: dashboardPresentation, fields: [], selection: 'single', selection_label: text('theme'),
      save_label: text('save'), cancel_label: text('cancel'), close_on_save: true,
      rows: getThemeOptions(locale).map(choice => ({ id: choice.value, label: choice.label,
        action: { kind: 'set_device_appearance', label: choice.label, value: choice.value } })) }
  } }
  if (view === 'account-notifications' || view.startsWith('notification:')) {
    const preferences = prepareNotificationPreferences(user)
    const labels = prepareNotificationCategoryLabels(user, locale)
    const bounce = view === 'account-notifications' ? prepareNotificationBounce(user) : null
    return {
      ...bounce ? { opens: `${ACCOUNT_NOTIFICATIONS_PATH}/${NOTIFICATION_CATEGORIES[0]}` } : {},
      queries: [preferences.query, labels.query, ...bounce ? [bounce.query] : []],
      async read(session: AccountSession, [settingsResult, labelsResult, bounceResult]: D1Result[]): Promise<CatalogScreenDocument> {
        const names = labels.read(labelsResult!)
        const settings = preferences.read(settingsResult!)
        if (bounce) {
          const bounced = bounce.read(bounceResult!)
          const rows = NOTIFICATION_CATEGORIES.map(category => ({
            id: category, label: names[category], icon: NOTIFICATION_CATEGORY_ICONS[category],
            symbol: NOTIFICATION_SYMBOLS[category], summary: describeNotificationSetting(settings[category], locale),
            to: `${ACCOUNT_NOTIFICATIONS_PATH}/${category}`, screen: true as const,
          }))
          return { title: platformText(locale, 'cms_metadata.account.notifications'), presentation: dashboardPresentation, fields: [], rows, auto_open: `${ACCOUNT_NOTIFICATIONS_PATH}/${NOTIFICATION_CATEGORIES[0]}`, device_control: 'notifications', notification_control: deviceNotificationControl(locale),
            ...(bounced ? { issues: [{ group: 'email', title: text('alerts_to_value_1_are_bouncing', { value_1: bounced.address }),
              detail: text('the_last_one_bounced_value_1_value_2', {
                value_1: formatTimestamp(bounced.failed_at, locale, bounced.timezone, { dateStyle: 'medium', timeStyle: 'short' }),
                value_2: bounced.error ? `: ${bounced.error}` : '.',
              }) }] } : {}) }
        }
        const category = view.slice('notification:'.length)
        if (!isNotificationCategory(category)) throw new HTTPError({ statusCode: 404, message: text('account_notification_category_unavailable') })
        const phoneVerified = Boolean((session.user as { phoneNumberVerified?: boolean }).phoneNumberVerified)
        return { title: names[category], presentation: dashboardPresentation, save_label: text('save'), cancel_label: text('cancel'),
          commit: { kind: 'save_notification_preferences', path: '/api/user/notification-preferences', method: 'PATCH', body: { category } },
          fields: CHANNELS.map(key => ({ key, label: text(key), kind: 'toggle',
            value: String(settings[category][key]), disabled: key === 'email' ? isMandatoryEmailCategory(category) : key === 'whatsapp' && !phoneVerified })),
          rows: phoneVerified ? [] : [{ id: 'add-whatsapp', label: text('add_a_whatsapp_number'), icon: 'i-lucide-phone', symbol: 'phone',
            to: `${ACCOUNT_SETTINGS_DESTINATION.to}/personal` }],
        }
      },
    }
  }
  const payments = prepareBuyerPayments(user)
  const memberships = includeMemberships ? prepareBuyerMemberships(user) : null
  return {
    queries: [...payments.queries, ...memberships ? [memberships.query] : []],
    async read(_session: AccountSession, results: D1Result[]): Promise<CatalogScreenDocument> {
      const { entries } = payments.read(results)
      const membershipsRows: CatalogRow[] = (memberships?.read(results.at(-1)!) ?? []).map(membership => ({
        id: membership.id,
        label: membership.title,
        group: 'memberships',
        icon: 'i-lucide-repeat', symbol: 'repeat', image: '/images/empty-states/memberships.webp', image_fit: 'contain',
        lines: [membership.organization_name],
        action: {
          kind: 'open_billing_portal', label: text('manage'),
          path: `/api/account/memberships/${encodeURIComponent(membership.id)}/portal`,
          return_path: `${ACCOUNT_SETTINGS_DESTINATION.to}/payments`,
        },
      }))
      const now = new Date()
      const groups = [...new Set(entries.map(entry => paymentYearLabel(entry, now, locale)))].map(label => ({ id: label, label }))
      return {
        title: platformText(locale, 'cms_metadata.account.payments'), presentation: dashboardPresentation, fields: [],
        empty_title: text('no_payments_yet'), empty_illustration: PAYMENT_ART,
        image_size: 64, empty_image_size: 112, page_size: 10, more_label: text('show_more'),
        groups: [...membershipsRows.length ? [{ id: 'memberships', label: text('memberships'), pinned: true }] : [], ...groups],
        rows: [...membershipsRows, ...entries.map((entry): CatalogRow => ({
          id: entry.id, label: paymentHeadline(entry, locale),
          summary: [entry.organization_name, paymentWhenLabel(entry, locale), paymentAmountLabel(entry, locale)].filter(Boolean).join('\n'),
          lines: [entry.organization_name, paymentWhenLabel(entry, locale)].filter((line): line is string => Boolean(line)),
          value: paymentMoney(entry.amount, entry.currency, locale), value_detail: entry.currency,
          image: entry.image_url ?? PAYMENT_ART, image_fit: entry.image_url ? 'cover' : 'contain', icon: 'i-lucide-receipt', symbol: 'receipt', group: paymentYearLabel(entry, now, locale),
          // Released iPhone builds, which read no memberships, refuse a row that opens a screen they do not have.
          ...(includeMemberships ? { to: entry.to } : {}),
        }))],
      }
    },
  }
}

/**
 * An account screen as a pane: what it reads for the signed-in reader, and its rows linked to the account screens they open. `params` are the
 * screen's own query: where a calendar or onboarding returns to, and the plan a workspace is chosen for.
 */
export function accountScreenPane(event: H3Event, view: AccountScreenView, includeMemberships = true, params = event.url.searchParams): AccountPane<CatalogScreenDocument | AgreementScreen> {
  const env = cloudflareEnv(event)
  return {
    refuse: () => new HTTPError({ statusCode: 401, message: platformText(applicationLocale(event), 'cms.account_sign_in_required'), data: { code: 'AUTHENTICATION_REQUIRED' } }),
    prepare(user) {
      if (view.startsWith('booking-sign:')) {
        const signing = prepareAccountAgreementSign(event, user, view.slice('booking-sign:'.length))
        return { queries: signing.queries, read: (session, rows) => signing.read(session.user, rows) }
      }
      const plan = prepareAccountScreen(event, env, view, user, includeMemberships, params)
      return { queries: plan.queries, ...'opens' in plan && plan.opens ? { opens: plan.opens } : {}, async read(session, rows) {
        const screen = await plan.read(session, rows)
        const link = (row: CatalogRow) => {
          const document = row.to ? accountScreenReference(row.to) : undefined
          return document ? { ...row, document } : row
        }
        return finishCatalogDocument(event, { ...screen, rows: screen.rows.map(link), ...(screen.cards ? { cards: screen.cards.map(link) } : {}),
          ...(screen.primary_action ? { primary_action: link(screen.primary_action) } : {}) })
      } }
    },
  }
}
