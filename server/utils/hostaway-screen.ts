import { HTTPError, type H3Event } from 'nitro'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, roleAllows } from '~/server/utils/member-access'
import { organizationFeaturesFromRow, organizationFeaturesQuery } from '~/server/utils/cms-capabilities'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { HOSTAWAY_EXPORT_MAX_BYTES, HOSTAWAY_EXPORT_REQUIRED, hostawayExportReservations, readHostawayExport, type HostawayExportField } from '~/server/integrations/hostaway'
import { importStayMigration, previewStayMigration, verifyStayMigration } from '~/server/domain/stay-migration'
import { listStayHomes, type StayAccess } from '~/server/domain/stays'
import type { CloudflareEnv } from '~/server/utils/auth'
import type { DbClient } from '~/server/db'
import { isRecord } from '~/server/utils/type-guards'
import { addLocalDays, formatCalendarDate, formatCalendarRange, localDateAt } from '~/utils/timezone'
import { hashIdentifier } from '~/server/utils/hourly-rate-limit'

type Step = NonNullable<CatalogScreenDocument['steps']>[number]
const ids = ['upload', 'columns', 'homes', 'review', 'verify', 'handover'] as const
type StepId = typeof ids[number]
const titles = ['hostaway_export', 'hostaway_match_columns', 'hostaway_match_homes', 'hostaway_review', 'check_airbnb_calendars', 'hostaway_handover']
const EXPORT_HELP = 'https://support.hostaway.com/hc/en-us/articles/360021922293-Reservations-Download-Reservations-via-CSV'

const columnLabels: Record<HostawayExportField, string> = {
  id: 'hostaway_reservation_id', listingMapId: 'hostaway_listing', guestName: 'hostaway_guest_name', arrivalDate: 'check_in',
  departureDate: 'hostaway_checkout', channelName: 'booking_channels', status: 'status', totalPrice: 'total', currency: 'insights_currency',
  adults: 'hostaway_adults', children: 'hostaway_children', infants: 'hostaway_infants', confirmationCode: 'hostaway_confirmation',
  channelReservationId: 'hostaway_channel_confirmation', guestEmail: 'email', phone: 'phone', hostNote: 'private_note',
  monthlyRate: 'monthly_rent', paidAmount: 'import_rent_already_paid', paidDate: 'date_received', paidPeriod: 'import_rent_payment_period', rentDueDay: 'rent_due_day',
}

function guide(locale: string) {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const steps: Step[] = ids.map((id, index): Step => ({
    id, title: t(titles[index]!), progress: t('step_value_1_of_value_2', { value_1: index + 1, value_2: ids.length }),
    ...(['columns', 'homes', 'review'].includes(id) && { back_label: t('back') }),
    fields: [], controls: [], ...(id !== 'handover' ? { next_label: t(id === 'review' ? 'hostaway_import' : id === 'verify' ? 'check_airbnb_calendars' : 'next') } : {}),
  }))
  const by = (id: StepId) => steps[ids.indexOf(id)]!
  const controls = (id: StepId, fields: CatalogField[]) => Object.assign(by(id), { fields: fields.map(field => field.key), controls: fields })
  controls('upload', [
    { key: 'csv', label: t('hostaway_reservation_export'), value: '', kind: 'text_file', text_file: { choose_label: t('hostaway_choose_csv'), failure_label: t('hostaway_export_error'), max_bytes: HOSTAWAY_EXPORT_MAX_BYTES } },
    { key: 'paused', label: t('hostaway_paused'), value: 'false', kind: 'toggle', accepted_value: 'true' },
  ])
  Object.assign(by('upload'), {
    instructions: [t('hostaway_pause'), t('hostaway_download'), t('hostaway_include'), t('hostaway_sequence'), t('lease_csv_help')],
    rows: [
      { id: 'export-help', label: t('hostaway_export_instructions'), external_url: EXPORT_HELP, icon: 'i-lucide-book-open' },
      { id: 'lease-export-template', label: t('lease_csv_template'),
        action: { kind: 'download', label: t('lease_csv_template'), filename: 'lease-import.csv',
          text: 'lease_id,property,tenant_name,tenant_email,lease_start,lease_end,channel,status,total,currency,adults,monthly_rent,paid_amount,paid_on\n' } },
    ],
  })
  return { steps, by, controls, t }
}

/** The guide starts with an unsaved text file. Its first paint shares the workspace feature and membership batch. */
export function hostawayScreenPane(event: H3Event, slug: string): MemberPane<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const { steps, t } = guide(locale)
  return {
    slug, statements: [organizationFeaturesQuery({ sql: BATCH_VIEWER.organization })],
    async read({ organization, rows }) {
      const [feature] = rows[0]!.results
      if (!organizationFeaturesFromRow(feature as Parameters<typeof organizationFeaturesFromRow>[0]).includes('stays')
        || !await roleAllows({ ...organization, permissions: { operations: ['update'] } })) throw new HTTPError({ statusCode: 404, message: t('page_not_found') })
      const base = `/dashboard/${encodeURIComponent(slug)}/integrations`
      return {
        title: t('migrate_from_hostaway'), back_to: base, presentation: dashboardPresentation, fields: [], rows: [],
        steps, active_step: 'upload', back_step_label: t('back'), cancel_label: t('cancel'),
        commit: { kind: 'submit_request', path: `/api/dashboard/stays/migration/preview?${new URLSearchParams({ org: slug })}`, method: 'POST',
          step_key: 'step', steps_key: 'steps', next_failed_label: t('the_migration_could_not_be_completed') },
      }
    },
  }
}

/** An answer advances the guide with the next server-authored step. The export and credentials remain in the open form. */
export async function advanceHostawayScreen(db: DbClient, env: CloudflareEnv, access: StayAccess, locale: string, input: Record<string, unknown>) {
  const { steps, by, controls, t } = guide(locale)
  const next = (id: StepId) => {
    // The form already holds the selected CSV. Returning the first step's controls never echoes its contents.
    return { next: id, steps }
  }
  const fail = (key: string, statusCode = 422) => {
    throw new HTTPError({ statusCode, message: t(key) })
  }
  if (!access.manage || access.operationalOnly) fail('the_migration_could_not_be_completed', 403)
  if (input.paused !== true) fail('hostaway_pause')
  const exported = readHostawayExport(input.csv)
  const { headers, suggested } = exported
  const selected = isRecord(input.columns) ? input.columns : {}
  controls('columns', [
    { key: 'date_format', kind: 'select', label: t('hostaway_date_format'), value: typeof input.date_format === 'string' ? input.date_format : 'iso',
      choices: [{ value: 'iso', label: 'YYYY-MM-DD' }, { value: 'mdy', label: 'MM/DD/YYYY' }, { value: 'dmy', label: 'DD/MM/YYYY' }] },
    { key: 'decimal_format', kind: 'select', label: t('hostaway_decimal_format'), value: typeof input.decimal_format === 'string' ? input.decimal_format : 'dot',
      choices: [{ value: 'dot', label: '1,234.50' }, { value: 'comma', label: '1.234,50' }] },
    ...Object.entries(columnLabels).map(([key, label]): CatalogField => {
      const optional = !HOSTAWAY_EXPORT_REQUIRED.some(field => field === key)
      const choice = selected[key]
      return { key: `columns.${key}`, label: t(label), kind: 'select', optional, value: typeof choice === 'string' ? choice : suggested[key] ?? '',
        choices: [...optional ? [{ value: '', label: t('none') }] : [], ...headers.map(header => ({ value: header, label: header }))] }
    }),
  ])
  by('columns').instructions = [t('hostaway_confirm_columns')]
  if (input.step === 'upload') return next('columns')

  const reservations = hostawayExportReservations(exported, input.columns, input.date_format, input.decimal_format)
  const homes = await listStayHomes(db, access)
  const draft = { homes, reservations }
  if (!homes.length) fail('add_your_airbnb_homes_first', 409)
  const timezone = homes[0]!.timezone
  const today = localDateAt(new Date(), timezone)
  const listingIds = [...new Set(reservations.filter(row => row.departureDate >= today).map(row => row.listingMapId))]
  const homeChoices = homes.map(home => ({ value: home.product_id, label: home.internal_name }))
  const matched = isRecord(input.homes) ? input.homes : {}
  const stepHomes: CatalogField[] = listingIds.map((id, index) => ({
    key: `listing_${index}`, label: t('blawby_home_for_value_1', { value_1: id }), value: typeof matched[id] === 'string' ? matched[id] : '',
    kind: 'select', choices: homeChoices,
  }))
  controls('homes', [...stepHomes,
    { key: 'blocks', label: t('hostaway_blocks'), kind: 'records', optional: true, value: JSON.stringify(input.blocks ?? []), invalid_label: t('complete_every_row'),
      records: { item_label: t('hostaway_block_number', { value_1: '{value_1}' }), remove_label: t('remove_value_1', { value_1: '{value_1}' }), add_label: t('hostaway_add_block'),
        columns: [
          { key: 'product_id', kind: 'choice', label: t('places_to_stay'), choices: homeChoices },
          { key: 'from', kind: 'text', label: t('hostaway_first_blocked_date'), hint: 'YYYY-MM-DD' },
          { key: 'to', kind: 'text', label: t('hostaway_first_available_date'), hint: 'YYYY-MM-DD' },
        ] } },
    { key: 'checked_blocks', label: t('hostaway_checked_blocks'), kind: 'toggle', value: String(input.checked_blocks === true), accepted_value: 'true' },
    { key: 'account_id', label: t('hostaway_account_id'), kind: 'text', value: '', optional: true, trim: true },
    { key: 'client_secret', label: t('hostaway_api_secret'), kind: 'text', value: '', optional: true, secret: true, trim: true },
  ])
  by('homes').instructions = [t('hostaway_check_blocks'), t('in_hostaway_open_settings_hostaway_api_and_create_an_api_secret')]
  if (input.step === 'columns') return next('homes')
  if (input.checked_blocks !== true) fail('hostaway_checked_blocks')
  if (Boolean(input.account_id) !== Boolean(input.client_secret)) fail('hostaway_credentials_required')

  input.homes = Object.fromEntries(listingIds.map((id, index) => {
    const key = `listing_${index}`
    if (!homeChoices.some(home => home.value === input[key])) fail('hostaway_match_homes')
    return [id, input[key]]
  }))
  if (new Set(Object.values(input.homes as Record<string, string>)).size !== listingIds.length) fail('hostaway_unique_homes')
  const fingerprint = await hashIdentifier(JSON.stringify([access.organizationId, input.csv, input.columns, input.date_format, input.decimal_format, input.homes, input.blocks, input.account_id]))
  const present = (preview: Awaited<ReturnType<typeof previewStayMigration>>) => {
    const needsAttention = preview.listings.some(listing => listing.stays.some(stay => stay.state === 'needs_attention'))
    const seasons = preview.seasonal_rules.map((rule): CatalogRow => ({ id: `season-${rule.source_id}`, label: rule.name, ...rule.partial && { summary: t('hostaway_season_not_moved') } }))
    const rows: CatalogRow[] = [...seasons.length ? [{ id: 'seasons', heading: true as const, label: t('seasonal_rules') }, ...seasons] : [],
      ...preview.listings.flatMap((listing): CatalogRow[] => [
      { id: listing.listing_id, heading: true, label: homeChoices.find(home => home.value === listing.product_id)?.label ?? listing.name },
      ...listing.stays.map(stay => ({
        id: stay.source_id, label: stay.guest_name || stay.source_id, lines: [formatCalendarRange(stay.check_in_date, stay.check_out_date, locale, today)],
        summary: stay.issue ?? t(stay.state === 'existing' ? 'hostaway_existing' : stay.state === 'ready' ? 'hostaway_ready' : 'hostaway_stay_issue'),
      })),
      ...listing.seasons.map(season => ({ id: `${listing.listing_id}-season-${season.source_id}-${season.from}`, label: season.name, summary: formatCalendarRange(season.from, addLocalDays(season.to, -1), locale, today) })),
      ...listing.blocks.map(block => ({ id: `${listing.listing_id}-${block.from}`, label: t('hostaway_blocks'), summary: formatCalendarRange(block.from, addLocalDays(block.to, -1), locale, today) })),
    ])]
    by('review').instructions = [t(needsAttention ? 'hostaway_correct_export' : 'hostaway_review_detail')]
    by('review').rows = rows
    by('review').base = { fingerprint }
    if (needsAttention || !preview.listings.length) delete by('review').next_label
    by('verify').base = { fingerprint }
  }
  if (input.step === 'homes') {
    present(await previewStayMigration(db, env, access, input, draft))
    return next('review')
  }
  if (input.fingerprint !== fingerprint) fail('hostaway_review', 409)
  if (input.step === 'review') {
    const result = await importStayMigration(db, env, access, input, draft)
    present(result)
    return next(result.remaining ? 'review' : 'verify')
  }
  if (input.step !== 'verify') fail('the_migration_could_not_be_completed')
  const { homes: checks } = await verifyStayMigration(db, env, access, input, draft)
  const verified = checks.length > 0 && checks.every(home => home.state === 'verified')
  const stage = by(verified ? 'handover' : 'verify')
  stage.instructions = [t(verified ? 'occupied_dates_are_protected' : 'the_handover_needs_attention'), t(verified ? 'hostaway_reopen' : 'hostaway_pause')]
  stage.rows = checks.map(home => ({
    id: home.product_id, label: home.name, summary: t(home.state === 'verified' ? 'occupied_dates_are_protected' : 'the_handover_needs_attention'),
    lines: home.unverified_dates.length ? [home.unverified_dates.map(date => formatCalendarDate(date, locale)).join(', ')] : undefined,
  }))
  stage.base = { fingerprint }
  if (verified) stage.rows.push({ id: 'airbnb-listings', label: t('hostaway_open_airbnb'), external_url: 'https://www.airbnb.com/hosting/listings' })
  return next(stage.id as StepId)
}
