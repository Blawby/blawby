import { HTTPError, type H3Event } from 'nitro'
import { ACCOUNT_AVATAR_MAX_BYTES, ACCOUNT_PHONE_OTP_LENGTH, AVAILABILITY_PROFILE_CONCERNS, ACCOUNT_LOGIN_PATH, ACCOUNT_MENU_PATH, ACCOUNT_NOTIFICATIONS_PATH, ACCOUNT_SETTINGS_DESTINATION, ACCOUNT_WORKSPACE_PICKER, getThemeOptions, accountAvailabilityPath, accountRows, accountScreenReference, accountSignOutRow, accountWorkspaceDeletionPath, describeDevice, paymentAmountLabel, paymentHeadline, paymentWhenLabel, paymentYearLabel, type AccountScreenView } from '~/shared/account-screen'
import { scopedAvailabilityReturn } from '~/shared/calendar-settings'
import { deviceNotificationControl } from '~/server/utils/device-notifications'
import { menuInstallPrompt, searchPalette } from '~/server/utils/dashboard-menu'
import { offer, offerActionLabel, offerDestination } from '~/shared/offers'
import { WEEKDAYS } from '~/shared/reservation-hours'
import type { CatalogRow, CatalogScreen, CatalogScreenDocument } from '~/shared/catalog-screen'
import { ACCOUNT_ACTIVITY_FILTERS, ACCOUNT_ACTIVITY_PATH, accountActivityPath, type AccountActivityFilter, type AccountActivityItem } from '~/shared/account-activity'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { paymentMoney, paymentRows, paymentStateLabel } from '~/shared/payment-display'
import { pickupOrderStatus } from '~/shared/goods'
import { platformText } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'
import { cloudflareEnv } from '~/server/utils/api-response'
import { SESSION_FRESH_AGE_SECONDS } from '~/server/utils/auth'
import type { AccountPane, AccountSession } from '~/server/utils/dashboard-context'
import { addLocalDays, formatCalendarDate, formatTimestamp, isValidCalendarDate, isValidTimezone, localDateAt, localDateTimeToInstant, timezoneLabel, TIMEZONE_OPTIONS } from '~/utils/timezone'
import { executeBatch, type BatchQuery } from '~/server/db'
import { prepareNotificationBounce, prepareNotificationCategoryLabels, prepareNotificationPreferences } from '~/server/domain/notification-preferences'
import { prepareBuyerActivities, prepareBuyerPayments } from '~/server/domain/payments/buyer'
import { describeNotificationSetting, isMandatoryEmailCategory, isNotificationCategory, NOTIFICATION_CATEGORIES, NOTIFICATION_CATEGORY_ICONS } from '~/shared/notification-categories'
import { prepareBuyerMemberships } from '~/server/domain/memberships'
import { prepareAccountBookingScreen } from '~/server/utils/account-booking-screen'
import { preparePurchaseDetails, type DashboardBookingDetails } from '~/server/utils/dashboard-booking-details'
import { prepareAccountWorkspaces } from '~/server/utils/account-workspaces'
import { prepareMemberCalendarConflicts, prepareMemberSchedulingSettings } from '~/server/domain/member-scheduling'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { assertRoleAllows, roleAllows } from '~/server/utils/member-access'
import { prepareActiveOnboardingDraft } from '~/server/utils/onboarding-drafts'
import { onboardingReturnTarget, readOnboardingScreen } from '~/server/utils/onboarding-screen'
import { WEBSITE_ONBOARDING_CREATE_ACTION, WEBSITE_ONBOARDING_RESUME_ACTION } from '~/shared/onboarding-flow'
import { formatPhone } from '~/utils/phone'
import { validatedInternalPath } from '~/shared/auth/return-target'
import { isNewSalePlan } from '~/shared/billing-model'
import { organizationRoleLabel, roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { describeWorkspace, personalWorkspace } from '~/server/utils/workspace-description'
import { finishCatalogDocument } from '~/server/utils/dashboard-catalog'

/** Where the account settings open their personal information, beside them on a wide screen. */
const ACCOUNT_PERSONAL_PATH = `${ACCOUNT_SETTINGS_DESTINATION.to}/personal`

/** The row an availability screen opens beside it on a wide screen, as a suffix of its path: hours, then their timezone; a profile, its name. */
export function availabilityOpens(section?: string, concern?: string) {
  return !section ? '/hours' : concern ? undefined : section === 'hours' ? '/hours/timezone' : section === 'profile' ? '/profile/name' : undefined
}

export function accountAvailabilityScreen(
  path: string, context: NonNullable<CatalogScreenDocument['availability_context']>,
  organization: { slug: string; name: string; canManageBilling: boolean; own: boolean }, locale: string, section?: string, concern?: string, calendarReturn?: string,
  reference: (path: string, calendarReturn?: string) => CatalogRow['document'] = accountScreenReference,
): CatalogScreenDocument {
  type ScheduleControl = NonNullable<CatalogScreenDocument['schedule_control']>
  const schedule = context.scheduling
  const document: CatalogScreenDocument = { title: platformText(locale, 'cms_metadata.account.profile_availability'), presentation: dashboardPresentation, availability_context: context, fields: [], rows: [] }
  const destination = (suffix: string) => path + suffix + (calendarReturn ? '?' + new URLSearchParams({ calendar_return: calendarReturn }) : '')
  const row = (id: string, label: string, to: string, summary?: string, icon?: string, symbol?: string, group?: string): CatalogRow => ({
    id, label, summary, icon, symbol, group, to: destination(to), document: reference(path + to, calendarReturn),
  })
  const profileLabels = { name: 'Name', photo: 'Photo', bio: 'About you', published: 'Publish profile' } as const
  const week = [1, 2, 3, 4, 5, 6, 0].map(weekday => {
    const id = WEEKDAYS[weekday]!
    return { weekday, id, label: id[0]!.toUpperCase() + id.slice(1) }
  })
  if (!section) {
    return { ...document, back_to: calendarReturn, auto_open: destination(availabilityOpens()!),
      groups: [{ id: 'availability', label: 'Availability' }, { id: 'profile', label: 'Profile' }, { id: 'connect', label: 'Calendar' }],
      rows: [
        row('hours', 'Hours', '/hours', schedule?.timezone ? timezoneLabel(schedule.timezone) : 'Not set', 'i-lucide-clock', 'clock', 'availability'),
        row('time-off', 'Time off', '/time-off', schedule?.time_off ? `${schedule.time_off.length} dates` : 'Not set', 'i-lucide-calendar-off', 'calendar.badge.minus', 'availability'),
        row('profile', 'Public profile', '/profile', !schedule ? 'Not set' : schedule.public_approved ? 'Published' : 'Not published', 'i-lucide-contact-round', 'person.crop.rectangle', 'profile'),
        row('google-calendar', 'Google Calendar sync', '/google-calendar', schedule?.calendar_account_id ? 'Connected' : 'Not connected', 'i-logos-google-calendar', 'calendar.badge.clock', 'connect'),
      ],
    }
  }
  if (section === 'hours' && !concern) {
    return { ...document, title: 'Hours', auto_open: destination(availabilityOpens(section)!), rows: [
      row('timezone', 'Timezone', '/hours/timezone', schedule?.timezone ? timezoneLabel(schedule.timezone) : 'Not set', 'i-lucide-globe-2', 'globe'),
      ...week.map(day => row(day.id, day.label, `/hours/${day.id}`, schedule?.weekly
        ? schedule.weekly.filter(slot => slot.weekday === day.weekday).map(slot => `${slot.start}–${slot.end}`).join(', ') || 'Unavailable' : 'Not set')),
    ] }
  }
  if (section === 'profile' && !concern) {
    return { ...document, title: 'Public profile', auto_open: destination(availabilityOpens(section)!),
      rows: AVAILABILITY_PROFILE_CONCERNS.filter(id => id !== 'published' || context.can_manage).map(id => row(id, profileLabels[id], `/profile/${id}`, {
        name: schedule?.public_name ?? undefined, photo: undefined, bio: schedule?.public_bio ?? undefined,
        published: schedule?.public_approved ? 'Published' : 'Not published',
      }[id])),
    }
  }
  const base = `/api/organizations/${encodeURIComponent(context.organization_id)}/members/${encodeURIComponent(context.member_id)}`
  const timezoneWarning = 'Choose your timezone in Hours first.'
  const common = { retry: 'Retry', use_saved: 'Use saved values', timezone_required: timezoneWarning, not_set: 'Not set' }
  const control = (title: string, kind: ScheduleControl['kind'], labels: ScheduleControl['labels'], options: Partial<ScheduleControl> = {}): CatalogScreenDocument => ({
    ...document, title, device_control: 'member_schedule', schedule_control: {
      kind, labels: { ...common, ...labels }, save_label: 'Save', cancel_label: 'Cancel', scheduling_path: `${base}/scheduling`, ...options,
    },
  })
  if (section === 'hours' && concern === 'timezone') return control('Timezone', 'timezone', { input: 'Timezone', search: 'Search timezones' }, {
    lead: schedule?.timezone ? undefined : 'Choose a timezone before adding working hours and time off.',
    options: [...new Set([...(schedule?.timezone ? [schedule.timezone] : []), ...TIMEZONE_OPTIONS])].map(value => ({ value, label: `${timezoneLabel(value)} (${value})` })),
  })
  if (section === 'hours') {
    const day = week.find(day => day.id === concern)
    if (day) return control(day.label, 'weekly', { available: 'Available', start: 'Starts at', end: 'Ends at', add: 'Add hours', remove: 'Remove hours' }, {
      weekday: day.weekday, default_start: '09:00', default_end: '17:00', lead: schedule?.timezone ? undefined : 'Choose your timezone in Hours before adding working hours.',
    })
  }
  if (section === 'time-off') {
    const timezone = schedule?.timezone
    const date = timezone ? addLocalDays(localDateAt(new Date(), timezone), 1) : undefined
    return control('Time off', 'time_off', { start: 'Starts', end: 'Ends', time: 'Time', add: 'Add time off', remove: 'Remove' }, {
      lead: timezone ? 'Block dates when you’re away.' : 'Choose your timezone in Hours before adding time off.',
      ...(date && timezone ? {
        today: localDateAt(new Date(), timezone),
        default_start: localDateTimeToInstant(date, '09:00', timezone).toISOString(),
        default_end: localDateTimeToInstant(date, '17:00', timezone).toISOString(),
      } : {}),
    })
  }
  if (section === 'profile') {
    const lead = 'Saving changes removes approval until an owner or admin publishes the profile again.'
    if (concern === 'name' || concern === 'bio') return control(profileLabels[concern], concern, {
      input: profileLabels[concern], available: 'available',
    }, { lead, max_length: concern === 'name' ? 100 : 2000 })
    if (concern === 'photo') return { ...control(profileLabels.photo, 'photo', {
      use_account: 'Use your account photo', choose: 'Select profile photo', change: 'Change photo', add: 'Add a photo', remove: 'Remove photo',
    // Your own account photo is yours to use; another member's photo comes from the workspace's media library.
    }, { lead, ...organization.own ? { account_photo: true } : { media_upload_path: `/api/editor/organizations/${encodeURIComponent(context.organization_id)}/media/upload` } }), image_size: 64 }
    if (concern === 'published' && context.can_manage) return control(profileLabels.published, 'published', { input: profileLabels.published }, {
      lead: 'Publish this name, photo and bio on the offerings you host. A public name is required.',
    })
  }
  if (section === 'google-calendar') return control('Google Calendar sync', 'google_calendar', {
    provider: 'Google Calendar', linked: 'Connected', reconnect: 'Reconnect Google Calendar', connect: 'Connect Google Calendar',
    enabled: 'Check my calendar for conflicts',
    enabled_detail: 'Clients can’t book you when Google Calendar shows you busy. Only busy times are read, never what an event is.',
    timezone_required: 'Choose your timezone in Hours before connecting Google Calendar.',
    locked: 'Your plan does not include this connection.',
    billing: offerActionLabel(offer('calendar_sync')),
    locked_detail: `An owner of ${organization.name} can turn this on from Plan and billing.`,
    different_account: 'That is a different Google account. Reconnect using the account already selected for this calendar.',
  }, {
    lead: 'Busy on your calendar? Booked out on your website. New bookings show up on your calendar.',
    calendar_path: `${base}/calendar`, authorization_path: `/api/dashboard/connection-authorization?${new URLSearchParams({ org: organization.slug })}`,
    ...(organization.canManageBilling ? { billing_to: offerDestination(offer('calendar_sync'), `/dashboard/${encodeURIComponent(organization.slug)}`) } : {}),
  })
  throw new HTTPError({ statusCode: 404, message: 'This profile or availability field is unavailable.' })
}

const NOTIFICATION_SYMBOLS = {
  account_security: 'lock.shield', reservations_bookings: 'calendar.badge.checkmark', messages: 'bubble.left',
  tasks: 'checklist', reviews: 'star', review_requests: 'star.bubble', organization_and_billing: 'building.2',
  product_news: 'megaphone',
} as const
const PAYMENT_ART = '/images/empty-states/payments.webp'
const CHANNEL_LABELS = { email: 'Email', whatsapp: 'WhatsApp', push: 'Push' } as const


/**
 * The account's sessions still open and the sign-in methods linked to it, as statements its page's batch carries: the rows Better Auth's
 * listSessions and listUserAccounts read. Like them, it answers only a session signed in within the last day, and an administrator's
 * impersonation of the account is not one of its devices (the admin plugin drops it from listSessions).
 */
/**
 * The most devices the page lists: Better Auth's listSessions returns at most 100 too. Those are the most recently active, so the reader's own
 * session, signed in within the day, is among them.
 */
const LOGIN_DEVICE_LIMIT = 100

function prepareLoginMethods(event: H3Event, account: string | BatchQuery) {
  const user = typeof account === 'string' ? { query: '?', params: [account] } : account
  const queries: BatchQuery[] = [
    { query: `SELECT id, token, "userAgent", "ipAddress", "updatedAt" FROM session WHERE "userId" = ${user.query} AND "expiresAt" > unixepoch() AND "impersonatedBy" IS NULL
      ORDER BY "updatedAt" DESC, id LIMIT ${LOGIN_DEVICE_LIMIT}`, params: user.params ?? [] },
    { query: `SELECT id, "accountId", "providerId", "userId", scope, "createdAt", "updatedAt" FROM account WHERE "userId" = ${user.query}`, params: user.params ?? [] },
  ]
  return { queries, read(session: AccountSession, [sessionRows, accountRows]: D1Result[], timezone: string) {
    if (Date.now() - new Date(session.session.createdAt).getTime() >= SESSION_FRESH_AGE_SECONDS * 1000) {
      throw new HTTPError({ statusCode: 403, message: 'Sign in again to view your sign-in methods and device history.', data: { code: 'SESSION_NOT_FRESH' } })
    }
    const locale = applicationLocale(event)
    const current = session.session.token
    const instant = (seconds: number) => new Date(seconds * 1000)
    const sessions = sessionRows!.results as { id: string; token: string; userAgent: string | null; ipAddress: string | null; updatedAt: number }[]
    const linked_accounts = (accountRows!.results as { id: string; accountId: string; providerId: string; userId: string; scope: string | null; createdAt: number; updatedAt: number }[])
      .map(({ scope, createdAt, updatedAt, ...linked }) => ({ ...linked, createdAt: instant(createdAt), updatedAt: instant(updatedAt), scopes: scope?.split(',') ?? [] }))
    const devices: CatalogScreen = {
      title: 'Device history', fields: [],
      rows: sessions.map(item => ({ ...item, updatedAt: instant(item.updatedAt), current: item.token === current }))
        .sort((a, b) => Number(b.current) - Number(a.current) || b.updatedAt.getTime() - a.updatedAt.getTime())
        .map(item => {
          const time = formatTimestamp(item.updatedAt, locale, timezone)
          return { id: item.id, label: describeDevice(item.userAgent, locale),
            summary: item.current ? 'Current session' : time,
            lines: [[item.ipAddress, time + (timezone === 'UTC' ? ' UTC' : '')].filter(Boolean).join(' · ')],
            ...(item.current ? {} : { query: { token: item.token } }) }
        }),
    }
    return { linked_accounts, devices }
  } }
}

/** The account's devices and sign-in methods read on their own, for the installed apps' view. */
export async function readLoginMethods(event: H3Event, session: AccountSession, timezone: string) {
  const plan = prepareLoginMethods(event, session.user.id)
  return plan.read(session, await executeBatch(cloudflareEnv(event).DB, plan.queries, { operation: 'Read the account sign-in methods' }), timezone)
}

function prepareLoginScreen(event: H3Event, account: string | BatchQuery) {
  const methods = prepareLoginMethods(event, account)
  return { queries: methods.queries, read: async (session: AccountSession, results: D1Result[]) => readLoginScreen(event, session, results, methods) }
}

function readLoginScreen(event: H3Event, session: AccountSession, results: D1Result[], plan: ReturnType<typeof prepareLoginMethods>): CatalogScreenDocument {
  const timezone = event.req.headers.get('x-blawby-timezone') ?? 'UTC'
  if (!isValidTimezone(timezone)) throw new HTTPError({ statusCode: 400, message: 'Choose a valid timezone', data: { code: 'INVALID_TIMEZONE', field: 'timezone' } })
  const { email, emailVerified } = session.user
  const groups = [{ id: 'login', label: 'Login' }, { id: 'devices', label: 'Device history' }, { id: 'delete', label: 'Delete account' }]
  const rows: CatalogRow[] = [
    { id: 'email', group: 'login', label: 'Email', summary: email,
      badge: { label: emailVerified ? 'Verified' : 'Not verified', tone: emailVerified ? 'success' : 'warning' } },
    { id: 'password', group: 'login', label: 'Password', summary: 'Sent to your email as a reset link.',
      action: { kind: 'request_password_reset', label: 'Update', to: '/forgot-password', email, notice: 'Check your email for a password reset link.' } },
  ]
  const screen = { title: 'Login & security', presentation: dashboardPresentation, rows, fields: [], groups }
  let methods: ReturnType<typeof plan.read>
  try {
    methods = plan.read(session, results, timezone)
  } catch (error) {
    if (!(error instanceof HTTPError) || error.data?.code !== 'SESSION_NOT_FRESH') throw error
    const label = 'Sign in again'
    rows.push({ id: 'sign-in-again', group: 'devices', label, summary: error.message,
      action: { kind: 'reauthenticate', label, return_path: ACCOUNT_LOGIN_PATH } })
    return screen
  }
  const providers = new Set(methods.linked_accounts?.map(account => account.providerId))
  for (const provider of [{ id: 'google', label: 'Google', symbol: 'g.circle' }, { id: 'apple', label: 'Apple', symbol: 'apple.logo' }] as const) {
    const connected = providers.has(provider.id)
    rows.push({ id: provider.id, group: 'login', label: provider.label, symbol: provider.symbol, summary: connected ? 'Connected' : 'Not connected',
      ...(connected ? {} : { action: { kind: 'link_login_provider', label: `Connect ${provider.label}`, provider: provider.id, return_path: ACCOUNT_LOGIN_PATH } }) })
  }
  for (const { query, ...device } of methods.devices.rows) {
    rows.push({ ...device, group: 'devices', ...(query?.token
      ? { action: { kind: 'revoke_login_session', label: 'Log out this device', token: query.token } }
      : { badge: { label: 'Current session', tone: 'neutral' }, summary: undefined }) })
  }
  const linkedApple = providers.has('apple')
  rows.push({ id: 'delete', group: 'delete', label: 'Delete account',
    action: { kind: 'delete_account', label: 'Delete account',
      confirmation: 'This permanently deletes your account and saved cards and signs you out on every device. Businesses keep their payment records. If you are the only owner of a workspace, transfer ownership or delete that workspace first.',
      confirmation_label: 'Type DELETE to confirm', confirmation_value: 'DELETE', cancel_label: 'Cancel',
      requires_password: providers.has('credential'), password_label: 'Password', linked_apple: linkedApple,
      ...(linkedApple ? { apple_help: { label: 'Manage Sign in with Apple', to: 'https://support.apple.com/en-us/102571' } } : {}) },
  })
  return screen
}

function activityUpcoming(item: AccountActivityItem, now: Date) {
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
    const date = item.starts_at && item.timezone
      ? isValidCalendarDate(item.starts_at) ? formatCalendarDate(item.starts_at, locale) : formatTimestamp(item.starts_at, locale, item.timezone)
      : formatTimestamp(item.created_at, locale, 'UTC', { dateStyle: 'medium' })
    const status = item.kind === 'payment' ? paymentStateLabel({
      captured_amount: item.status === 'captured' || item.status === 'refunded' ? 1 : 0,
      refunded_amount: item.status === 'refunded' ? 1 : 0,
    }, locale) : undefined
    return {
      id: `${item.kind}-${item.id}`, group, label: item.title, lines: [date, item.organization_name].filter((line): line is string => Boolean(line)),
      image: item.image_url, image_fit: 'cover', icon: item.kind === 'payment' ? 'i-lucide-receipt' : 'i-lucide-calendar-days',
      symbol: item.kind === 'payment' ? 'receipt' : 'calendar',
      ...(range === 'cancelled' ? { badge: { label: platformText(locale, 'cms.cancelled'), tone: 'error' } } : status ? { badge: { label: status, tone: 'neutral' } } : {}),
      to: accountActivityPath(item.kind, item.id), native: 'account-record',
      query: item.kind === 'payment' ? { payment_id: item.id } : item.conversation_id
        ? { conversation_id: item.conversation_id } : { booking_id: item.booking_id! },
    }
  }
  return {
    title: platformText(locale, range === 'past' ? 'cms.past_activity' : range === 'cancelled' ? 'cms.cancelled' : 'cms.upcoming'),
    filter_label: 'Bookings', active_filter: range,
    filters: ACCOUNT_ACTIVITY_FILTERS.map(filter => ({ ...filter, document: accountScreenReference(filter.to) })),
    presentation: dashboardPresentation, image_size: 96, fields: [], row_style: 'cards',
    empty_illustration: '/images/empty-states/calendar.webp', empty_image_size: 112,
    empty_title: range === 'past' ? 'No past activity yet' : range === 'cancelled' ? 'No cancelled visits' : 'No upcoming visits',
    groups: range === 'past' ? [{ id: 'visits', label: 'Past' }, { id: 'purchases', label: platformText(locale, 'cms.purchases') }] : undefined,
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
  const pickup = record.order ? pickupOrderStatus(record.order) : null
  const pickupStatus = pickup ? platformText(locale, pickup) : null
  const rows: CatalogRow[] = [{
    id: 'purchase', group: 'purchase', label: record.name, image: record.resource_photo_urls[0], image_fit: 'cover',
    icon: 'i-lucide-receipt', symbol: 'receipt',
    lines: [record.organization_name, `${payment.captured_amount > 0 ? 'Paid' : 'Created'} ${formatTimestamp(record.created_at, locale, 'UTC')}`],
  }]
  if (record.guest_name) rows.push({ id: 'buyer', group: 'purchase', label: platformText(locale, 'cms.buyer'), summary: record.guest_name })
  if (record.contact_phone) rows.push({ id: 'call', group: 'purchase', label: 'Call host', icon: 'i-lucide-phone',
    symbol: 'phone', external_url: `tel:${record.contact_phone}` })
  if (pickupStatus) rows.push({ id: 'pickup', group: 'purchase', label: platformText(locale, 'shop.pickup'),
    summary: `${record.location_title} · ${pickupStatus}` })
  rows.push(...paymentRows({ payment, refunds }, locale, { group: 'payment', own: true }))
  return {
    title: record.status, presentation: dashboardPresentation, fields: [], rows,
    image_size: 96, groups: [{ id: 'purchase', label: 'Purchase' }, { id: 'payment', label: platformText(locale, 'cms.payment_info') }],
  }
}

function prepareAccountScreen(event: H3Event, env: ReturnType<typeof cloudflareEnv>, view: AccountScreenView, user: string | BatchQuery, includeMemberships: boolean, params: URLSearchParams) {
  const locale = applicationLocale(event)
  const text = (key: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${key}`, values)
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
            to: `${ACCOUNT_SETTINGS_DESTINATION.to}/organizations`, native: 'account-organizations' })
        } else if (organization) {
          const label = platformText(locale, 'cms_metadata.menu.switch_to', { name: organization.name })
          const to = describeWorkspace(organization, locale).sections[0]!.to
          rows.push({ id: 'switch-organization', label, icon: 'i-lucide-repeat-2', symbol: 'arrow.left.arrow.right',
            action: { kind: 'switch_workspace', label, organization_id: organization.id, to } })
        } else {
          rows.push({ id: 'website-setup', label: onboarding.label,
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
        empty_title: organizations.length ? 'No workspaces allow you to edit availability.' : 'Join a workspace to set your availability.', empty_illustration: '/images/empty-states/calendar.webp', empty_image_size: 112,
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
    const conflicts = section === 'google-calendar' ? prepareMemberCalendarConflicts(organizationId, target) : null
    const plan = prepareOrganizationPlan(organizationId)
    const opened = availabilityOpens(section, concern)
    return {
      // A screen opened from a calendar returns there, which its member's workspace decides once read; only one that doesn't is planned ahead.
      ...opened && !params.get('calendar_return') ? { opens: accountAvailabilityPath(organizationId) + opened } : {},
      queries: [membership, settings.query,
        { query: `${plan.query.query} AND EXISTS (${membership.query})`, params: [...plan.query.params, ...membership.params] },
        ...(conflicts ? [conflicts.query] : [])],
      async read(_session: AccountSession, [memberResult, scheduleResult, subscription, candidates]: D1Result[]): Promise<CatalogScreenDocument> {
        const member = memberResult!.results[0] as { id: string; role: string; slug: string; name: string } | undefined
        if (!member) throw new HTTPError({ statusCode: 403, message: 'You are not a member of this organization.' })
        await assertRoleAllows({ organizationId, role: member.role, permissions: { scheduling: ['own'] } })
        const canManage = await roleAllows({ organizationId, role: member.role, permissions: { members: ['update'] } })
        const schedule = settings.read(scheduleResult!)
        const calendarSync = getPlanEntitlements(plan.read(subscription!)).calendar_sync === true
        const path = accountAvailabilityPath(organizationId)
        const context = { organization_id: organizationId, member_id: member.id, can_manage: canManage, calendar_sync: calendarSync, scheduling: schedule }
        const canManageBilling = section === 'google-calendar' && await roleAllows({ organizationId, role: member.role, permissions: { billing: ['update'] } })
        const document = accountAvailabilityScreen(path, context, { slug: member.slug, name: member.name, canManageBilling, own: true }, locale, section, concern, scopedAvailabilityReturn(params.get('calendar_return'), member.slug))
        if (!conflicts || !calendarSync || !schedule || schedule.calendar_status !== 'ready') return document
        if (!schedule.timezone) throw new HTTPError({ statusCode: 409, message: 'The linked calendar has no saved timezone.' })
        const timezone = schedule.timezone
        const result = conflicts.read(schedule, candidates!)
        if (!result.calendar_conflict_count) return document
        return { ...document, groups: [{ id: 'conflicts', label: `Calendar conflicts (${result.calendar_conflict_count})` }],
          rows: result.calendar_conflicts.map(conflict => ({
            id: conflict.session_id, group: 'conflicts',
            label: `${conflict.booking_count} ${conflict.booking_count === 1 ? 'booking' : 'bookings'} overlap your busy time`,
            summary: `${formatTimestamp(conflict.starts_at, 'en', timezone, { dateStyle: 'medium', timeStyle: 'short' })} – ${formatTimestamp(conflict.ends_at, 'en', timezone, { timeStyle: 'short' })}`,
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
        const menu = `/dashboard/${encodeURIComponent(organization.slug)}/products?kind=dish`
        const found = (kind: string, label: string, to: string) => issues.push({ id: `setup:${organization.id}:${kind}`, group: 'setup', label, to })
        if (state.onboarding_status !== 'active') found('website', text('setup_website', { name }), WEBSITE_ONBOARDING_RESUME_ACTION.to)
        else if (organization.vertical === 'restaurant') {
          const manages = organization.catalog_access === 'products'
          if (manages && !state.dishes) found('menu', text('setup_no_menu', { name }), menu)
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
          summary: `${organization.workspace.label} · ${organizationRoleLabel(organization.role, locale)}`,
          image: organization.image_url, image_fit: 'contain', avatar: true,
          ...(session.session.activeOrganizationId === organization.id ? { to } : {
            action: { kind: 'switch_workspace', label: organization.name, organization_id: organization.id, to },
          }),
          ...(organization.can_delete && removeDocument ? { remove: { label: text('delete_organization'), to: removeTo, document: removeDocument } } : {}),
        }
      })]
      const workspace = personalWorkspace(locale)
      const personal = workspace.sections[0]!
      rows.push(
        { id: 'personal', group: 'other', label: workspace.label, icon: personal.icon, symbol: personal.symbol,
          ...(session.session.activeOrganizationId ? { action: { kind: 'switch_workspace', label: workspace.label, organization_id: null, to: personal.to } } : { to: personal.to }) },
        { id: 'join', group: 'other', label: 'Join with an invitation', icon: 'i-lucide-mail-plus', symbol: 'envelope.badge',
          action: { kind: 'join_invitation', to: '/dashboard/account/invitations/{id}', label: 'Join with an invitation', input_label: text('invitation_link'), submit_label: text('continue'),
            cancel_label: text('cancel'), error: 'Enter a valid Blawby invitation link.' } },
      )
      return {
        title: platformText(locale, 'cms_metadata.account.organizations'), presentation: dashboardPresentation, fields: [], rows,
        groups: [{ id: 'setup', label: text('setup_needed') }, { id: 'organizations', label: 'Your organizations' }, { id: 'other', label: text('more_options') }],
        empty_group: 'organizations', empty_title: text('no_organizations_yet'), empty_illustration: '/images/empty-states/homes.webp',
        image_size: 48, empty_image_size: 112,
        ...(rows.some(row => row.remove) ? { edit_label: text('edit'), done_label: text('done') } : {}),
        ...(website_setup_action ? { primary_action: { id: 'website-setup', label: website_setup_action.label,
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
        title: text('choose_an_organization'), lead: text('you_work_on_more_than_one_pick_the_one_to_open'), presentation: dashboardPresentation, fields: [],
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
    const draft = prepareActiveOnboardingDraft(user, true)
    const returnTo = onboardingReturnTarget(params.get('returnTo'))
    return { queries: [draft.query], read: (session: AccountSession, [result]: D1Result[]) => readOnboardingScreen(env, locale, session.user.id, draft.read(result!), returnTo) }
  }
  if (view.startsWith('workspace-delete:')) {
    const organizationId = view.slice('workspace-delete:'.length)
    const member = typeof user === 'string' ? { query: '?', params: [user] } : user
    return { queries: [{
      query: `SELECT o.name, m.role FROM organization o JOIN member m ON m.organizationId = o.id
        WHERE o.id = ? AND m.userId = ${member.query}`, params: [organizationId, ...member.params ?? []],
    }], async read(_session: AccountSession, [membership]: D1Result[]): Promise<CatalogScreenDocument> {
      const target = membership!.results[0] as { name: string; role: string } | undefined
      if (!target || !await roleAllows({ organizationId, role: target.role, permissions: { organization: ['delete'] } })) {
        throw new HTTPError({ statusCode: 403, message: 'Only an owner can delete this organization', data: { code: 'ORGANIZATION_DELETE_FORBIDDEN' } })
      }
      return { title: text('delete_organization'), presentation: dashboardPresentation, fields: [], rows: [{
        id: organizationId, label: target.name, icon: 'i-lucide-trash-2', symbol: 'trash',
        action: { kind: 'delete_workspace', label: 'Delete permanently',
          confirmation: 'Permanently deletes this organization, its site, locations, content and media, and removes access for its other members. Your Stripe account stays open so you can still manage payments already taken in Stripe; no new payments are accepted. This cannot be undone.',
          confirmation_label: 'Type DELETE to confirm', confirmation_value: 'DELETE', cancel_label: text('cancel'),
          organization_id: organizationId, return_path: ACCOUNT_WORKSPACE_PICKER.to },
      }] }
    } }
  }
  if (view === 'account-login') return prepareLoginScreen(event, user)
  if (view === 'account-personal') return { queries: [], async read(session: AccountSession): Promise<CatalogScreenDocument> {
    const user = session.user as typeof session.user & { phoneNumber?: string | null; phoneNumberVerified?: boolean }
    const phone = user.phoneNumber ?? ''
    return { title: text('personal_information'), presentation: dashboardPresentation, rows: [], image_size: 96, fields: [
      { key: 'image', kind: 'photo', label: 'Photo', value: user.image ?? '', hint: 'A familiar face for your account.',
        edit: { kind: 'upload_avatar', label: text('edit'), cancel_label: text('cancel'), method: 'POST', path: '/api/user/avatar',
          field: 'file', max_bytes: ACCOUNT_AVATAR_MAX_BYTES,
          ...(user.image ? { remove: { label: 'Remove photo', path: '/api/auth/update-user', field: 'image' } } : {}) } },
      { key: 'name', kind: 'text', label: 'Display name', value: user.name, empty_label: 'Not provided',
        edit: { kind: 'update_profile_name', label: user.name ? text('edit') : 'Add', cancel_label: text('cancel'), save_label: text('save'),
          method: 'POST', path: '/api/auth/update-user' } },
      { key: 'email', kind: 'text', label: 'Email address', value: user.email, disabled: true },
      { key: 'phoneNumber', kind: 'phone', label: text('whatsapp_number'), value: phone, ...(phone ? { display_value: formatPhone(phone) } : {}),
        empty_label: 'Not provided', hint: 'Notifications and codes are sent over WhatsApp.',
        ...(phone ? { badge: { label: user.phoneNumberVerified ? 'Verified' : 'Not verified', tone: user.phoneNumberVerified ? 'success' : 'neutral' } } : {}),
        edit: { kind: 'verify_phone_number', label: phone ? text('edit') : 'Add', cancel_label: text('cancel'), save_label: 'Verify and save',
          method: 'POST', path: '/api/auth/phone-number/send-otp',
          verify: { path: '/api/auth/phone-number/verify', title: 'Enter the code', detail: 'Sent to {phone} on WhatsApp.',
            label: 'Verify', code_label: 'Verification code', code_length: ACCOUNT_PHONE_OTP_LENGTH } } },
    ] }
  } }
  if (view === 'account-appearance') return { queries: [], async read(): Promise<CatalogScreenDocument> {
    return { title: platformText(locale, 'cms_metadata.account.appearance'), presentation: dashboardPresentation, fields: [], selection: 'single', selection_label: text('theme'),
      save_label: text('save'), cancel_label: text('cancel'), close_on_save: true,
      rows: getThemeOptions(locale).map(choice => ({ id: choice.value, label: choice.label, summary: choice.description,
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
            ...(bounced ? { issues: [{ group: 'email', title: `Alerts to ${bounced.address} are bouncing`,
              detail: `The last one bounced ${formatTimestamp(bounced.failed_at, locale, 'UTC', { dateStyle: 'medium', timeStyle: 'short' })}${bounced.error ? `: ${bounced.error}` : '.'}` }] } : {}) }
        }
        const category = view.slice('notification:'.length)
        if (!isNotificationCategory(category)) throw new HTTPError({ statusCode: 404, message: 'Notification category not found' })
        const phoneVerified = Boolean((session.user as { phoneNumberVerified?: boolean }).phoneNumberVerified)
        return { title: names[category], presentation: dashboardPresentation, save_label: text('save'), cancel_label: text('cancel'),
          commit: { kind: 'save_notification_preferences', path: '/api/user/notification-preferences', method: 'PATCH', body: { category } },
          fields: (Object.keys(CHANNEL_LABELS) as (keyof typeof CHANNEL_LABELS)[]).map(key => ({ key, label: CHANNEL_LABELS[key], kind: 'toggle',
            value: String(settings[category][key]), disabled: key === 'email' ? isMandatoryEmailCategory(category) : key === 'whatsapp' && !phoneVerified })),
          rows: phoneVerified ? [] : [{ id: 'add-whatsapp', label: 'Add a WhatsApp number', icon: 'i-lucide-phone', symbol: 'phone',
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
          image: entry.image_url ?? PAYMENT_ART, image_fit: entry.image_url ? 'cover' : 'contain', icon: 'i-lucide-receipt', symbol: 'receipt', group: paymentYearLabel(entry, now, locale), to: entry.to,
        }))],
      }
    },
  }
}

/**
 * An account screen as a pane: what it reads for the signed-in reader, and its rows linked to the account screens they open. `params` are the
 * screen's own query: where a calendar or onboarding returns to, and the plan a workspace is chosen for.
 */
export function accountScreenPane(event: H3Event, view: AccountScreenView, includeMemberships = true, params = event.url.searchParams): AccountPane<CatalogScreenDocument> {
  const env = cloudflareEnv(event)
  return {
    refuse: () => new HTTPError({ statusCode: 401, message: 'Sign in to view your account', data: { code: 'AUTHENTICATION_REQUIRED' } }),
    prepare(user) {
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
