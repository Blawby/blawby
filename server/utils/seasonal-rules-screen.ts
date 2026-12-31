import { HTTPError, type H3Event } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { deleteSeasonalRule, readSeasonalRules, requireSeasonalRules, saveSeasonalRule, seasonalRulesQueries } from '~/server/domain/seasonal-rules'
import { stayAccessFor, type SeasonalRule } from '~/server/domain/stays'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { finishCatalogDocument } from '~/server/utils/catalog-document'
import { readDashboardMemberResources, type MemberPane } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { organizationEventContext } from '~/server/utils/organization-events'
import { restrictedWeekdayFields } from '~/server/utils/stay-home-screen'
import { MAX_STAY_NIGHTS, SEASONAL_PRICE_CHANGE } from '~/shared/bookings'
import { addLocalDays } from '~/shared/calendar-date'
import { calendarSettingsLink } from '~/shared/calendar-settings'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { formatCalendarRange, localDateAt } from '~/utils/timezone'

const RULES_PATH = '/api/dashboard/seasonal-rules'

/** What a rule does, as its row and its choice on the calendar say it. */
export function seasonalRuleSummary(rule: SeasonalRule, locale: string): string {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const minimums = [...new Set([rule.min_nights, ...rule.day_of_week_min_nights ?? []].filter((nights): nights is number => nights !== null && nights > 0))].sort((a, b) => a - b)
  return [
    ...rule.price_change_percent === null ? [] : [new Intl.NumberFormat(locale, { style: 'percent', signDisplay: 'exceptZero' }).format(rule.price_change_percent / 100)],
    ...minimums.length ? [t('minimum_value_1_nights', { value_1: minimums.length > 1 ? `${minimums[0]}–${minimums.at(-1)}` : minimums[0]! })] : [],
    ...rule.max_nights === null ? [] : [t('maximum_value_1_nights', { value_1: rule.max_nights })],
    ...rule.restricted_checkin_weekdays.length ? [t('restricted_checkin')] : [],
    ...rule.restricted_checkout_weekdays.length ? [t('restricted_checkout')] : [],
  ].join(' · ')
}

/** The seasonal rules under the calendar's settings: every rule, or one with its settings and the dates it is on. */
export function seasonalRulesPane(event: H3Event, slug: string, scope: Record<string, string>, id: string | null): MemberPane<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const link = (path = '') => calendarSettingsLink(slug, scope, `/seasonal-rules${path}`)
  return { slug, statements: seasonalRulesQueries({ query: BATCH_VIEWER.organization, params: [] }), read: async ({ rows, env, organization }) => {
    requireSeasonalRules(await stayAccessFor(memberAccessPrincipal(organization, { env, event })))
    const rules = readSeasonalRules(rows)
    if (id === null) return finishCatalogDocument(event, {
      title: t('seasonal_rules'), ...rules.length ? { lead: t('seasonal_rules_lead') } : {}, presentation: dashboardPresentation, fields: [], back_to: calendarSettingsLink(slug, scope).to,
      empty_title: t('no_seasonal_rules_yet'), empty_detail: t('seasonal_rules_lead'), empty_illustration: '/images/empty-states/calendar.webp', empty_action: { label: t('add_seasonal_rule'), to: link('/new').to },
      rows: rules.map((rule): CatalogRow => ({ id: rule.id, label: rule.name, summary: seasonalRuleSummary(rule, locale), ...link(`/${rule.id}`) })),
      ...rules.length ? { primary_action: { id: 'add', label: t('add_seasonal_rule'), icon: 'i-lucide-plus', ...link('/new') } } : {},
    })
    const rule = id === 'new' ? null : rules.find(entry => entry.id === id)
    if (rule === undefined) throw new HTTPError({ statusCode: 404, message: t('page_not_found') })
    const nights = (key: string, label: string, value: number | null, extra: Partial<CatalogField> = {}): CatalogField => ({
      key, label, kind: 'number', value: value === null || value < 1 ? '' : String(value), optional: true, whole_number: true, min: 1, max: MAX_STAY_NIGHTS, suffix: t('nights'), placeholder: t('not_set'), ...extra })
    const byDay = rule?.day_of_week_min_nights ?? Array<number>(7).fill(-1)
    const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
    const today = localDateAt(new Date(), organization.timezone)
    const request = `${RULES_PATH}${rule ? `/${rule.id}` : ''}?${new URLSearchParams({ org: slug })}`
    return finishCatalogDocument(event, {
      title: rule?.name ?? t('add_seasonal_rule'), presentation: dashboardPresentation, back_to: link().to, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, allow_unchanged: false, require_valid_save: true,
      fields: [
        { key: 'name', label: t('name'), kind: 'text', value: rule?.name ?? '', max_length: 100, trim: true },
        { key: 'price_change_percent', label: t('price_change'), kind: 'number', value: rule?.price_change_percent == null ? '' : String(rule.price_change_percent), optional: true, whole_number: true, signed: true, ...SEASONAL_PRICE_CHANGE,
          suffix: '%', hint: t('seasonal_price_change_hint'), figure: { signed_percent: true, range: { min: -50, max: 100, step: 1, initial: 0 } } },
        nights('min_nights', t('minimum_nights'), rule?.min_nights ?? null),
        nights('max_nights', t('maximum_nights'), rule?.max_nights ?? null),
        // Airbnb's Customize by check-in day: a day without its own minimum takes the season's.
        ...byDay.map((value, day) => nights(`day_of_week_min_nights.${day}`, weekday.format(new Date(Date.UTC(2024, 0, 1 + day))), value,
          day === 0 ? { section_heading: t('customize_by_check_in_day') } : {})),
        ...restrictedWeekdayFields(rule ?? { restricted_checkin_weekdays: [], restricted_checkout_weekdays: [] }, locale, t),
      ],
      ...rule ? { groups: [{ id: 'dates', label: t('dates') }, { id: 'delete', label: '' }] } : {},
      rows: rule ? [
        ...rule.dates.length ? rule.dates.map((run): CatalogRow => ({ id: `${run.product_id}:${run.from}`, group: 'dates', label: run.internal_name, summary: formatCalendarRange(run.from, addLocalDays(run.to, -1), locale, today),
          to: `/dashboard/${encodeURIComponent(slug)}/calendar/nights?${new URLSearchParams({ product_ids: JSON.stringify([run.product_id]), from: run.from < today ? today : run.from, to: run.to })}` }))
          : [{ id: 'no-dates', group: 'dates', label: t('seasonal_rule_has_no_dates') }],
        { id: 'delete', group: 'delete', label: t('delete_seasonal_rule'), action: { kind: 'request', label: t('delete_seasonal_rule'), return_to: link().to, requests: [{ path: request, method: 'DELETE' }],
          confirm: { title: t('delete_seasonal_rule'), detail: t('delete_seasonal_rule_detail'), confirm_label: t('delete_seasonal_rule'), cancel_label: t('cancel') } } },
      ] : [],
      commit: { kind: 'submit_request', path: request, method: rule ? 'PUT' : 'POST', base: { day_of_week_min_nights: byDay }, return_to: link().to },
    } satisfies CatalogScreenDocument)
  } }
}

async function seasonalRuleWrite(event: H3Event) {
  const { env, db, organization, session } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  access.audit = organizationEventContext(event, 'dashboard', session.user.id, session.session)
  return { env, db, access }
}

export async function writeSeasonalRule(event: H3Event) {
  const id = getRouterParam(event, 'seasonal_rule_id') ?? null
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const { env, db, access } = await seasonalRuleWrite(event)
  return jsonResponse(await saveSeasonalRule(db, env, access, body, id), { status: id === null ? 201 : 200 })
}

export async function removeSeasonalRule(event: H3Event) {
  const { env, db, access } = await seasonalRuleWrite(event)
  return jsonResponse(await deleteSeasonalRule(db, env, access, getRouterParam(event, 'seasonal_rule_id')!))
}
